from typing import TYPE_CHECKING, Any

from django.contrib import admin
from django.db import models
from django.forms import Media, ModelForm
from django.http import HttpRequest

from .fields import UploadedFileField
from .forms import FileFormMixin
from .widgets import UploadWidget


class FileAdminForm(FileFormMixin, ModelForm):
    pass


if TYPE_CHECKING:
    _ModelAdminBase = admin.ModelAdmin
else:
    _ModelAdminBase = object


class FileFormAdminMixin(_ModelAdminBase):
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

    def save_model(
        self, request: HttpRequest, obj: models.Model, form: Any, change: bool
    ) -> None:
        super().save_model(request, obj, form, change)

        form.delete_temporary_files()


class FileFormAdmin(FileFormAdminMixin, admin.ModelAdmin):
    pass
