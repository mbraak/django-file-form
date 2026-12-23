from typing import TYPE_CHECKING, Any

from django.contrib import admin
from django.core.files.uploadedfile import UploadedFile
from django.db import models
from django.forms import Media, ModelForm
from django.http import HttpRequest

from .fields import UploadedFileField
from .forms import FileFormMixin
from .util import get_list
from .widgets import UploadWidget

# ModelForm and ModelAdmin are generic only in django-stubs, not at runtime
if TYPE_CHECKING:
    _ModelFormBase = ModelForm[Any]
    _ModelAdminBase = admin.ModelAdmin[Any]
    _ModelAdminMixinBase = admin.ModelAdmin[Any]
else:
    _ModelFormBase = ModelForm
    _ModelAdminBase = admin.ModelAdmin
    _ModelAdminMixinBase = object


class FileAdminForm(FileFormMixin, _ModelFormBase):
    pass


def is_file_field_changed(form: FileFormMixin, field_name: str) -> bool:
    """
    Whether the user added or removed files. Django's has_changed doesn't know about
    the existing files that the upload widget sends with the form.
    """
    initial_files = [f for f in get_list(form.initial.get(field_name)) if f]
    files = [f for f in get_list(form.cleaned_data.get(field_name)) if f]

    # A new file can have the same name as the existing file that it replaces
    return any(isinstance(f, UploadedFile) for f in files) or sorted(
        f.name for f in initial_files
    ) != sorted(f.name for f in files)


def get_changed_fields(form: FileFormMixin) -> list[str]:
    """
    The changed fields without the hidden fields of FileFormMixin. For example, the
    form_id is different each time, and is not something that the user changed.
    """
    file_fields = form._file_form_field_names()
    changed_data = set(form.changed_data)

    def is_changed(field_name: str) -> bool:
        if field_name in file_fields:
            return (
                is_file_field_changed(form, field_name)
                or f"{field_name}-metadata" in changed_data
            )
        else:
            return field_name in changed_data

    hidden_fields = {"form_id", "s3_upload_dir", "upload_url"}
    for field_name in file_fields:
        hidden_fields |= {
            f"{field_name}-metadata",
            f"{field_name}-shown",
            f"{field_name}-uploads",
        }

    return [
        field_name
        for field_name in form.fields
        if field_name not in hidden_fields and is_changed(field_name)
    ]


class FileFormAdminMixin(_ModelAdminMixinBase):
    change_form_template = "django_file_form/admin_change_form.html"
    form = FileAdminForm
    formfield_overrides = {
        models.FileField: {
            "form_class": UploadedFileField,
            "widget": UploadWidget,
        }
    }

    @property
    def media(self) -> Media:
        file_form_media = Media(
            css={"all": ("file_form/file_form.css",)},
            js=(self.get_file_form_js(), "file_form/auto_init.js"),
        )

        return super().media + file_form_media

    def get_file_form_js(self) -> str:
        return "file_form/file_form.min.js"

    def save_related(
        self, request: HttpRequest, form: Any, formsets: Any, change: bool
    ) -> None:
        super().save_related(request, form, formsets, change)

        # Not in save_model, because the form can save uploaded files as related
        # objects. The form of a list_editable change list is not a FileFormMixin.
        if isinstance(form, FileFormMixin):
            form.delete_temporary_files()

    def construct_change_message(
        self, request: HttpRequest, form: Any, formsets: Any, add: bool = False
    ) -> Any:
        if not add and isinstance(form, FileFormMixin):
            # The form is saved already, so only the message uses changed_data
            form.changed_data = get_changed_fields(form)

        return super().construct_change_message(request, form, formsets, add)


class FileFormAdmin(FileFormAdminMixin, _ModelAdminBase):
    pass
