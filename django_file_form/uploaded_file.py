from __future__ import annotations

import os
import uuid
from typing import TYPE_CHECKING, Any, Literal, NotRequired, TypedDict

from django.core.exceptions import ImproperlyConfigured
from django.core.files import File, uploadedfile
from django.db.models.fields.files import FieldFile

from .signature import sign_placeholder, sign_s3_file

# Upload data that is exchanged with the frontend as JSON in the '<field>-uploads'
# input. Keep these in sync with the InitialFile types in
# frontend/src/uploads/base_upload.ts.


class InitialExistingFile(TypedDict):
    # The name in the storage; identifies the file
    name: str
    size: int
    type: Literal["existing"]
    # The name that is shown to the user. Older versions of the frontend don't send it.
    display_name: NotRequired[str]


class InitialPlaceholderFile(TypedDict):
    # Can be the primary key of a model
    id: int | str
    name: str
    # Proves that the placeholder comes from the server; see sign_placeholder
    signature: str
    size: int
    type: Literal["placeholder"]


class InitialS3File(TypedDict):
    id: str
    name: str
    size: int
    type: Literal["s3"]
    original_name: NotRequired[str]
    # Proves that the server gave the browser access to the file; see sign_s3_file.
    # It's empty when the form is submitted before the upload is completed.
    signature: NotRequired[str]


class InitialTusFile(TypedDict):
    id: str
    name: str
    size: int
    type: Literal["tus"]
    # Sent by the frontend (always empty); not included in the initial data from the server
    url: NotRequired[str]


InitialFile = (
    InitialExistingFile | InitialPlaceholderFile | InitialS3File | InitialTusFile
)


class PlaceholderUploadedFile:
    def __init__(
        self,
        name: str,
        file_id: int | str | None = None,
        size: int | None = None,
        metadata: Any = None,
    ) -> None:
        self.name = name
        self.file_id: int | str = file_id or uuid.uuid4().hex
        if size is None:
            self.size = os.path.getsize(self.name)
        else:
            self.size = size

        self.is_placeholder = True
        self.is_s3direct = False
        self.metadata = metadata

    def get_initial_data(self) -> InitialPlaceholderFile:
        return {
            "id": self.file_id,
            "name": self.name,
            "signature": sign_placeholder(self.file_id, self.name, self.size),
            "size": self.size,
            "type": "placeholder",
        }


class MissingS3UploadedFile:
    """
    An uploaded S3 file that is no longer in the bucket; for example, because the
    form is submitted twice. Also used for a file without a valid signature. The form
    field gives a validation error for it.
    """

    def __init__(self, file_id: str, name: str, original_name: str, size: int) -> None:
        self.file_id = file_id
        self.name = name
        self.original_name = original_name
        self.size = size
        self.is_placeholder = False
        self.is_s3direct = True
        self.metadata: Any = None


# Django's file classes are generic only in django-stubs, not at runtime
if TYPE_CHECKING:
    _UploadedFileBase = uploadedfile.UploadedFile[Any]
else:
    _UploadedFileBase = uploadedfile.UploadedFile


class UploadedTusFile(_UploadedFileBase):
    # Always set in __init__; UploadedFile allows None
    size: int

    def __init__(
        self, file_id: str, metadata: Any = None, *, file: File[Any], **kwargs: Any
    ) -> None:
        super().__init__(file=file, **kwargs)

        self.file_id = file_id
        self.size = file.size

        self.is_placeholder = False
        self.is_s3direct = False
        self.metadata = metadata

    def get_initial_data(self) -> InitialTusFile:
        return {
            "id": self.file_id,
            "name": self.name or "",
            "size": self.size,
            "type": "tus",
        }


try:
    from botocore.exceptions import ClientError
    from storages.backends.s3boto3 import S3Boto3StorageFile

    from django_file_form.s3_multipart.utils import get_storage

    # django-storages has no type information, so its classes are Any
    class S3UploadedFileWithId(S3Boto3StorageFile):  # type: ignore[misc]
        def __init__(
            self,
            file_id: str,
            name: str,
            original_name: str,
            size: int,
            metadata: Any = None,
            **kwargs: Any,
        ) -> None:
            # This gets the object from S3, without the content. Raise the same error
            # for a missing file as S3Boto3Storage.open.
            try:
                super().__init__(name=name, mode="rb", storage=get_storage(), **kwargs)
            except ClientError as error:
                if error.response["ResponseMetadata"]["HTTPStatusCode"] == 404:
                    raise FileNotFoundError(f"File does not exist: {name}") from error
                raise

            self.file_id = file_id
            self.original_name = original_name
            # self.size is derived from S3boto3StorageFile
            # but size is passed for consistency, and potentially
            # for validation
            self.is_placeholder = False
            self.is_s3direct = True
            self.metadata = metadata

        def get_initial_data(self) -> InitialS3File:
            return {
                "id": self.file_id,
                "name": self.name,
                "original_name": self.original_name,
                "signature": sign_s3_file(self.name, self.obj.e_tag),
                "size": self.size,
                "type": "s3",
            }

except (ImportError, ImproperlyConfigured):  # pragma: no cover
    # S3 is an optional feature but we keep the symbol
    class S3UploadedFileWithId:  # type: ignore[no-redef]
        pass


UploadedFileTypes = (
    FieldFile | PlaceholderUploadedFile | UploadedTusFile | S3UploadedFileWithId
)

UploadedFileTypesOrList = UploadedFileTypes | list[UploadedFileTypes]


def get_initial_data_from_field_file(
    field_file: FieldFile,
) -> InitialExistingFile | None:
    """Returns None if the file can't be read, for example because it's missing"""
    # A FieldFile without a name has no file
    if not field_file.name:
        return None

    try:
        return {
            "display_name": os.path.basename(field_file.name),
            "name": field_file.name,
            "size": field_file.size,
            "type": "existing",
        }
    except Exception:
        return None


def get_initial_data_from_uploaded_file(
    uploaded_file: UploadedFileTypes,
) -> InitialFile | None:
    if isinstance(uploaded_file, FieldFile):
        return get_initial_data_from_field_file(uploaded_file)
    else:
        return uploaded_file.get_initial_data()
