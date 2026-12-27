import json
import uuid
from typing import TYPE_CHECKING, Any, cast

from django.db.models.fields.files import FieldFile
from django.forms import CharField, Field, Form, HiddenInput
from django.urls import reverse

# UploadedFileField and MultipleUploadedFileField must be in this module because they are in the API;
# "X as X" marks an explicit re-export for type checkers
from .fields import MultipleUploadedFileField as MultipleUploadedFileField
from .fields import UploadedFileField as UploadedFileField
from .fields import UploadsField
from .uploaded_file import InitialFile, get_initial_data_from_uploaded_file
from .util import get_list
from .widgets.form_data import parse_uploads

if TYPE_CHECKING:
    _FormBase = Form
else:
    _FormBase = object


class FileFormMixin(_FormBase):
    s3_upload_dir: str | None = None

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        s3_upload_dir = kwargs.pop("s3_upload_dir", self.s3_upload_dir)

        super().__init__(*args, **kwargs)

        self._update_files_data()

        if s3_upload_dir is not None:
            self._add_hidden_field("s3_upload_dir", s3_upload_dir)
            self._add_hidden_field("upload_url", reverse("s3_upload"))
        else:
            self._add_hidden_field("upload_url", reverse("tus_upload"))

        self._add_hidden_field("form_id", uuid.uuid4())
        self._add_upload_inputs()
        self._add_metadata_inputs()
        self._add_shown_inputs()

    # override

    def get_initial_for_field(self, field: Field, field_name: str) -> Any:
        initial = super().get_initial_for_field(field, field_name)

        if not hasattr(field, "get_file_data"):
            return initial

        placeholder_field_name = self.add_prefix(field_name) + "-uploads"
        file_uploads_value = self.data.get(placeholder_field_name)

        if not file_uploads_value:
            return initial

        try:
            file_info_list = parse_uploads(file_uploads_value)
        except ValueError:
            # The form isn't valid; see UploadsField
            return initial

        existing_filenames_in_uploads = {
            file_info["name"]
            for file_info in file_info_list
            if file_info["type"] == "existing"
        }

        if isinstance(initial, list):
            return [
                initial_file
                for initial_file in initial
                if initial_file.name in existing_filenames_in_uploads
            ]
        else:
            if existing_filenames_in_uploads:
                return initial
            else:
                return None

    # new methods

    def delete_temporary_files(self) -> None:
        form_id = self.data.get(self.add_prefix("form_id"))

        if not form_id:
            return

        for field_name, field in self.fields.items():
            if hasattr(field, "delete_file_data"):
                prefixed_field_name = self.add_prefix(field_name)
                cast(UploadedFileField, field).delete_file_data(
                    prefixed_field_name, form_id
                )

    def get_removed_files(self, field_name: str) -> list[FieldFile]:
        """
        Returns the existing files of a field that the user removed or replaced. Use it
        after the form is validated, to delete the files and their model instances
        (file.instance).

        For MultipleUploadedFileField, a file that wasn't on the page is not removed. For
        example, someone else added it after the page was opened.
        """
        field = self.fields[field_name]

        if field.disabled or not self.is_valid():
            return []

        # Not self.get_initial_for_field, because that leaves out the removed files
        initial_files = [
            f
            for f in get_list(super().get_initial_for_field(field, field_name))
            if isinstance(f, FieldFile) and f
        ]
        kept_names = {
            f.name
            for f in get_list(self.cleaned_data.get(field_name))
            if isinstance(f, FieldFile)
        }
        removed_files = [f for f in initial_files if f.name not in kept_names]

        if isinstance(field, MultipleUploadedFileField):
            shown_names = self._get_shown_names(field_name)
            return [f for f in removed_files if f.name in shown_names]
        else:
            # A single file is always replaced, also if it wasn't on the page
            return removed_files

    # private

    def _add_hidden_field(self, name: str, initial: Any) -> None:
        self.fields[name] = CharField(
            widget=HiddenInput, initial=initial, required=False
        )

    def _add_metadata_inputs(self) -> None:
        for field_name in self._file_form_field_names():
            self._add_hidden_field(
                f"{field_name}-metadata",
                json.dumps(self._get_metadata_for_field(field_name)),
            )

    def _add_shown_inputs(self) -> None:
        """
        Add the names of the existing files that are on the page. The '-uploads' input
        can't be used for this, because the JavaScript code updates it.
        """
        for field_name in self._file_form_field_names():
            if isinstance(self.fields[field_name], MultipleUploadedFileField):
                shown_names = [
                    upload["name"]
                    for upload in self._get_upload_data_for_field(field_name)
                    if upload["type"] == "existing"
                ]
                self._add_hidden_field(f"{field_name}-shown", json.dumps(shown_names))

    def _add_upload_inputs(self) -> None:
        for field_name in self._file_form_field_names():
            self.fields[f"{field_name}-uploads"] = UploadsField(
                initial=json.dumps(self._get_upload_data_for_field(field_name)),
                required=False,
            )

    def _file_form_field_names(self) -> list[str]:
        return [
            field_name
            for field_name, field in self.fields.items()
            if hasattr(field, "get_file_data")
        ]

    def _get_metadata_for_field(self, field_name: str) -> dict[str, Any]:
        initial_values = get_list(self.initial.get(field_name, []))

        return {
            value.name: value.metadata
            for value in initial_values
            if hasattr(value, "metadata")
        }

    def _get_shown_names(self, field_name: str) -> list[Any]:
        try:
            names = json.loads(self.cleaned_data.get(f"{field_name}-shown") or "[]")
        except (RecursionError, ValueError):
            return []

        return names if isinstance(names, list) else []

    def _get_upload_data_for_field(self, field_name: str) -> list[InitialFile]:
        uploaded_files = get_list(self.initial.get(field_name, []))

        # Leave out files that can't be read, for example because they're missing
        return [
            initial_data
            for uploaded_file in uploaded_files
            if bool(uploaded_file)
            and (initial_data := get_initial_data_from_uploaded_file(uploaded_file))
        ]

    def _update_files_data(self) -> None:
        form_id = self.data.get(self.add_prefix("form_id"))

        if not form_id:
            return

        for field_name in self._file_form_field_names():
            # _file_form_field_names only returns fields that have get_file_data
            field = cast(UploadedFileField, self.fields[field_name])
            prefixed_field_name = self.add_prefix(field_name)

            file_data = field.get_file_data(prefixed_field_name, form_id)

            if file_data:
                # NB: django-formtools wizard uses dict instead of MultiValueDict, and
                # then a list of files is stored as one value
                files: Any = self.files

                if isinstance(file_data, list) and hasattr(files, "setlist"):
                    files.setlist(prefixed_field_name, file_data)
                else:
                    files[prefixed_field_name] = file_data
