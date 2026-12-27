import json
from typing import Any

from django.core import validators
from django.core.exceptions import ValidationError
from django.core.files.uploadedfile import UploadedFile
from django.db.models.fields.files import FieldFile
from django.forms import CharField, FileField, HiddenInput
from django.forms.widgets import FILE_INPUT_CONTRADICTION, Widget
from django.template.defaultfilters import filesizeformat
from django.utils.translation import gettext_lazy as _

from .conf import get_max_upload_size
from .models import TemporaryUploadedFile
from .uploaded_file import (
    MissingS3UploadedFile,
    PlaceholderUploadedFile,
    UploadedTusFile,
)
from .util import get_list
from .widgets import UploadMultipleWidget, UploadWidget
from .widgets.base_upload_widget import BaseUploadWidget
from .widgets.form_data import parse_placeholder_and_s3_upload, parse_uploads


class UploadedFileField(FileField):
    widget: type[BaseUploadWidget] = UploadWidget
    default_error_messages = {
        "file_too_large": _("File is too large. The maximum size is {size}."),
        "file_not_found": _("File is no longer available. Please upload it again."),
    }

    def __init__(self, *, accept: str | None = None, **kwargs: Any) -> None:
        self.accept = accept

        super().__init__(**kwargs)

    # override

    def to_python(self, data: Any) -> Any:
        if isinstance(data, MissingS3UploadedFile):
            raise ValidationError(
                f"{data.original_name}: {self.error_messages['file_not_found']}",
                code="file_not_found",
            )

        file = super().to_python(data)

        # The tus server already refuses a large file, but without JavaScript the
        # file is part of the form post. Existing files, placeholders and S3 files
        # are not an UploadedFile.
        max_size = get_max_upload_size()

        if (
            max_size is not None
            and isinstance(file, UploadedFile)
            and file.size is not None
            and file.size > max_size
        ):
            message = self.error_messages["file_too_large"].format(
                size=filesizeformat(max_size)
            )
            raise ValidationError(f"{file.name}: {message}", code="file_too_large")

        return file

    def widget_attrs(self, widget: Widget) -> dict[str, Any]:
        if self.accept:
            return {"accept": self.accept}
        else:
            return {}

    # new methods

    def delete_file_data(self, field_name: str, form_id: str) -> None:
        for f in TemporaryUploadedFile.objects.for_field_and_form(field_name, form_id):
            f.delete()

    def get_file_data(
        self, field_name: str, form_id: str
    ) -> UploadedTusFile | list[UploadedTusFile] | None:
        """Returns the uploaded file; MultipleUploadedFileField returns a list"""
        try:
            return (
                TemporaryUploadedFile.objects.for_field_and_form(field_name, form_id)
                .latest("created")
                .get_uploaded_file()
            )
        except TemporaryUploadedFile.DoesNotExist:
            return None

    def bound_data(self, data: Any, initial: Any) -> Any:
        if data in (None, FILE_INPUT_CONTRADICTION):
            return initial
        return data


class MultipleUploadedFileField(UploadedFileField):
    widget = UploadMultipleWidget
    default_error_messages = {
        "too_many_files": _("Too many files. The maximum number of files is {max}."),
    }

    def __init__(self, *, max_files: int | None = None, **kwargs: Any) -> None:
        self.max_files = max_files

        super().__init__(**kwargs)

    # override

    # These overrides are necessary to support multiple files. The FileField from Django doesn't support multiple files.

    def bound_data(self, data: Any, initial: Any) -> Any:
        result = []

        if initial:
            result += get_list(initial)

        if data:
            result += get_list(data)

        return result

    def clean(self, data: Any, initial: Any = None) -> Any:
        # Parameters:
        # * data: new data
        # * initial: initial data
        #
        # The original behaviour is to return either the new data or the initial data.
        # The new behaviour is to return the new data plus the initial data.
        return super().clean((data or []) + (initial or []))

    # Returns a list instead of a single file
    def to_python(self, data: Any) -> list[Any] | None:  # type: ignore[override]
        if data in validators.EMPTY_VALUES:
            return None
        elif isinstance(data, list):
            self._check_max_files(data)

            files = []
            errors = []

            # Show the errors of all files
            for f in data:
                # Don't validate the existing files again, like FileField; for example,
                # the file can be missing from the storage
                if isinstance(f, FieldFile):
                    files.append(f)
                    continue

                try:
                    files.append(super().to_python(f))
                except ValidationError as error:
                    errors.append(error)

            if errors:
                raise ValidationError(errors)

            return files
        else:
            return [data]

    def widget_attrs(self, widget: Widget) -> dict[str, Any]:
        attrs = super().widget_attrs(widget)

        attrs["multiple"] = "multiple"
        return attrs

    # new methods

    def get_file_data(self, field_name: str, form_id: str) -> list[UploadedTusFile]:
        temporary_uploaded_files = TemporaryUploadedFile.objects.for_field_and_form(
            field_name, form_id
        )

        return [f.get_uploaded_file() for f in temporary_uploaded_files]

    # private

    def _check_max_files(self, files: list[Any]) -> None:
        if self.max_files is None or len(files) <= self.max_files:
            return

        # Without new files, the form is still valid. Otherwise, a form that already has
        # too many files can't be saved; for example, after max_files is lowered.
        if all(isinstance(f, (FieldFile, PlaceholderUploadedFile)) for f in files):
            return

        raise ValidationError(
            self.error_messages["too_many_files"].format(max=self.max_files),
            code="too_many_files",
        )


class UploadsField(CharField):
    """The hidden '<field>-uploads' input, with the uploads of a field as JSON"""

    widget = HiddenInput
    default_error_messages = {
        # This message is translated by Django
        "invalid": _("Enter a valid JSON."),
    }

    def validate(self, value: Any) -> None:
        """
        Without this error, invalid data would be the same as no uploads, and then
        saving the form removes the existing files.
        """
        super().validate(value)

        try:
            parse_uploads(value)
        except ValueError as e:
            raise ValidationError(self.error_messages["invalid"], code="invalid") from e

    def bound_data(self, data: Any, initial: Any) -> Any:
        """
        Leave out the missing S3 files when the form is rendered again. Otherwise, the
        widget shows them as uploaded files.
        """
        value = super().bound_data(data, initial)

        if not value:
            return value

        try:
            uploads = parse_uploads(value)
        except ValueError:
            return initial

        available_uploads = [
            upload
            for upload in uploads
            if upload["type"] != "s3"
            or not isinstance(
                parse_placeholder_and_s3_upload(upload), MissingS3UploadedFile
            )
        ]

        if len(available_uploads) == len(uploads):
            return value

        return json.dumps(available_uploads)
