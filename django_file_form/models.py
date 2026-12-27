import os
from datetime import datetime
from pathlib import Path
from typing import Any

from django.conf import settings
from django.core.files.storage import FileSystemStorage, Storage
from django.db import models
from django.utils import timezone
from django.utils.module_loading import import_string

from . import conf
from .django_util import get_upload_path
from .model_manager import ModelManager

# Re-export uploaded files for backward compatibility; "X as X" marks an explicit
# re-export for type checkers
from .uploaded_file import PlaceholderUploadedFile as PlaceholderUploadedFile
from .uploaded_file import S3UploadedFileWithId as S3UploadedFileWithId
from .uploaded_file import UploadedTusFile


class TemporaryUploadedFileManager(ModelManager["TemporaryUploadedFile"]):
    def delete_unused_files(
        self, delete: bool = True, now: datetime | None = None
    ) -> list[str]:
        """Returns the names of the deleted files"""
        now = now or timezone.now()
        deleted_files = []

        for t in self.get_queryset():
            if t.must_be_deleted(now):
                deleted_files.append(Path(t.uploaded_file.name or "").name)

                if delete:
                    t.delete()

        temp_path = get_upload_path()

        for f in temp_path.iterdir():
            basename = f.name

            # A file without a record can be an upload that is still in progress, so
            # only delete it when the upload has expired
            if not self.get_for_file(basename) and is_expired_upload(f, now):
                deleted_files.append(basename)

                if delete:
                    f.unlink()

        return deleted_files

    def for_field_and_form(
        self, field_name: str, form_id: str
    ) -> "models.QuerySet[TemporaryUploadedFile]":
        return self.filter(form_id=form_id, field_name=field_name)

    def get_for_file(self, filename: str) -> "TemporaryUploadedFile | None":
        path = get_upload_path().joinpath(filename)
        media_root = Path(settings.MEDIA_ROOT)

        # The name of the record is relative to MEDIA_ROOT, also if
        # FILE_FORM_UPLOAD_DIR is an absolute path
        if path.is_relative_to(media_root):
            name = str(path.relative_to(media_root))
        else:
            name = get_upload_to_for_filename(filename)

        return self.try_get(uploaded_file=name)


def is_expired_upload(path: Path, now: datetime) -> bool:
    """
    An upload expires FILE_FORM_CACHE_TIMEOUT seconds after it is started. The file
    is changed while uploading, so a file that wasn't changed for that long belongs to
    an expired upload.
    """
    return now.timestamp() - path.stat().st_mtime >= conf.CACHE_TIMEOUT


def get_upload_to_for_filename(filename: str) -> str:
    path = getattr(settings, "FILE_FORM_UPLOAD_DIR", "temp_uploads")
    return os.path.join(path, filename)


def get_upload_to(_instance: "TemporaryUploadedFile", filename: str) -> str:
    return get_upload_to_for_filename(filename)


def get_temp_storage_class() -> type[Storage]:
    storage_class = getattr(settings, "FILE_FORM_TEMP_STORAGE", None)

    if storage_class:
        imported_class: type[Storage] = import_string(storage_class)
        return imported_class
    else:
        return FileSystemStorage


class TemporaryUploadedFile(models.Model):
    """
    TemporaryUploadedFile is used for temporary storage of an uploaded file.

    * Added when a file is uploaded using the tus AJAX upload
    * Removed when the form is submitted successfully
    * Or removed later by 'python manage.py delete_unused_files'
    """

    id = models.AutoField(primary_key=True)
    created = models.DateTimeField(default=timezone.now)
    uploaded_file = models.FileField(
        max_length=255, storage=get_temp_storage_class()(), upload_to=get_upload_to
    )
    original_filename = models.CharField(max_length=255)
    field_name = models.CharField(max_length=255, null=True, blank=True)
    file_id = models.CharField(max_length=40)
    form_id = models.CharField(max_length=40)

    objects = TemporaryUploadedFileManager()

    class Meta:
        indexes = [
            models.Index(
                fields=["form_id", "field_name"], name="form_id_field_name_idx"
            ),
        ]
        db_table = "django_file_form_uploadedfile"

    def __str__(self) -> str:
        return str(self.original_filename or "")

    def delete(self, *args: Any, **kwargs: Any) -> tuple[int, dict[str, int]]:
        name = self.uploaded_file.name

        if name and self.uploaded_file.storage.exists(name):
            self.uploaded_file.delete()

        return super().delete(*args, **kwargs)

    def get_uploaded_file(self) -> UploadedTusFile:
        return UploadedTusFile(
            file=self.uploaded_file, name=self.original_filename, file_id=self.file_id
        )

    def must_be_deleted(self, now: datetime | None = None) -> bool:
        now = now or timezone.now()

        return (now - self.created).days >= 1
