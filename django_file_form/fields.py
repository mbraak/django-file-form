from typing import Any

from django.core import validators
from django.core.exceptions import ValidationError
from django.core.files.uploadedfile import UploadedFile
from django.forms import FileField
from django.forms.widgets import FILE_INPUT_CONTRADICTION, Widget
from django.template.defaultfilters import filesizeformat
from django.utils.translation import gettext_lazy as _

from .conf import get_max_upload_size
from .models import TemporaryUploadedFile
from .uploaded_file import UploadedTusFile
from .util import get_list
from .widgets import UploadMultipleWidget, UploadWidget
from .widgets.base_upload_widget import BaseUploadWidget


class UploadedFileField(FileField):
    widget: type[BaseUploadWidget] = UploadWidget
    default_error_messages = {
        "file_too_large": _("File is too large. The maximum size is {size}."),
    }

    def __init__(self, *, accept: str | None = None, **kwargs: Any) -> None:
        self.accept = accept

        super().__init__(**kwargs)

    # override

    def to_python(self, data: Any) -> Any:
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
            return [super(MultipleUploadedFileField, self).to_python(f) for f in data]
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
