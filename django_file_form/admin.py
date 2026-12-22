from typing import TYPE_CHECKING

from django.contrib import admin

from .models import TemporaryUploadedFile

# ModelAdmin is generic only in django-stubs, not at runtime
if TYPE_CHECKING:
    _ModelAdminBase = admin.ModelAdmin[TemporaryUploadedFile]
else:
    _ModelAdminBase = admin.ModelAdmin


class TemporaryUploadedFileAdmin(_ModelAdminBase):
    list_display = ["original_filename", "created"]
    date_hierarchy = "created"


admin.site.register(TemporaryUploadedFile, TemporaryUploadedFileAdmin)
