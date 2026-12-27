import json
from collections.abc import Mapping
from functools import cached_property
from typing import Any

from django_file_form.signature import (
    get_signed_etag,
    is_same_etag,
    is_valid_placeholder,
)
from django_file_form.uploaded_file import (
    InitialFile,
    InitialS3File,
    MissingS3UploadedFile,
    PlaceholderUploadedFile,
    S3UploadedFileWithId,
)

PlaceholderOrS3File = (
    PlaceholderUploadedFile | S3UploadedFileWithId | MissingS3UploadedFile
)


def parse_s3_upload(
    upload_data: InitialS3File,
) -> S3UploadedFileWithId | MissingS3UploadedFile:
    missing_file = MissingS3UploadedFile(
        file_id=upload_data["id"],
        name=upload_data["name"],
        original_name=upload_data["original_name"],
        size=upload_data["size"],
    )

    # The key comes from the browser, so don't open the file without a valid signature.
    # The error is the same as for a missing file, so it doesn't tell if the file exists.
    signed_etag = get_signed_etag(upload_data["name"], upload_data.get("signature"))

    if signed_etag is None:
        return missing_file

    try:
        s3_file = S3UploadedFileWithId(
            file_id=upload_data["id"],
            name=upload_data["name"],
            original_name=upload_data["original_name"],
            size=upload_data["size"],
        )
    except FileNotFoundError:
        return missing_file

    # Another file can be uploaded with the same key after the file is moved or deleted
    if not is_same_etag(s3_file.obj.e_tag, signed_etag):
        return missing_file

    return s3_file


def parse_placeholder_and_s3_upload(
    upload_data: InitialFile,
) -> PlaceholderOrS3File | None:
    if upload_data["type"] == "placeholder":
        return PlaceholderUploadedFile(
            file_id=upload_data["id"],
            name=upload_data["name"],
            size=upload_data["size"],
        )
    elif upload_data["type"] == "s3":
        return parse_s3_upload(upload_data)
    else:
        return None


def is_valid_upload(upload: Any) -> bool:
    """Check the keys that the server uses; see InitialFile"""
    if not isinstance(upload, dict) or not isinstance(upload.get("name"), str):
        return False

    upload_type = upload.get("type")

    if upload_type in ("existing", "tus"):
        return True
    elif upload_type == "placeholder":
        # This makes the form invalid. Ignoring the placeholder would be the same as
        # removing the file.
        return is_valid_placeholder(upload)
    elif upload_type == "s3":
        size = upload.get("size")

        # The signature is checked in parse_s3_upload
        return (
            isinstance(upload.get("id"), str)
            and isinstance(upload.get("original_name"), str)
            and isinstance(size, int)
            # bool is a subclass of int
            and not isinstance(size, bool)
        )
    else:
        return False


def parse_uploads(raw_data: str | None) -> list[InitialFile]:
    """
    Parse the value of a '<field>-uploads' input. Raises ValueError if it isn't what
    the frontend sends.
    """
    if not raw_data:
        return []

    try:
        uploads = json.loads(raw_data)
    except RecursionError as e:
        raise ValueError("The uploads are nested too deeply") from e

    if not isinstance(uploads, list) or not all(map(is_valid_upload, uploads)):
        raise ValueError("Invalid uploads")

    return uploads


class FormData:
    def __init__(self, form_data: Mapping[str, Any], prefixed_field_name: str):
        self.form_data = form_data
        self.prefixed_field_name = prefixed_field_name

    @cached_property
    def s3_and_placeholder_uploads(
        self,
    ) -> list[PlaceholderOrS3File]:
        uploads = [
            upload
            for upload_data in self._uploads_field
            if (upload := parse_placeholder_and_s3_upload(upload_data))
        ]

        for upload in uploads:
            if upload.name in self._metadata:
                upload.metadata = self._metadata[upload.name]

        return uploads

    @cached_property
    def has_existing_uploads(self) -> bool:
        return any(
            upload_data["type"] == "existing" for upload_data in self._uploads_field
        )

    @cached_property
    def _uploads_field(self) -> list[InitialFile]:
        raw_data = self.form_data.get(self.prefixed_field_name + "-uploads")

        try:
            return parse_uploads(raw_data)
        except ValueError:
            # UploadsField gives the validation error
            return []

    @cached_property
    def _metadata(self) -> dict[str, Any]:
        raw_data = self.form_data.get(self.prefixed_field_name + "-metadata")

        if not raw_data:
            return {}

        try:
            parsed_data = json.loads(raw_data)

            if not isinstance(parsed_data, dict):
                return {}
            else:
                return parsed_data
        except Exception:
            return {}
