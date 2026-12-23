import json
from collections.abc import Mapping
from functools import cached_property
from typing import Any

from django_file_form.uploaded_file import (
    InitialFile,
    MissingS3UploadedFile,
    PlaceholderUploadedFile,
    S3UploadedFileWithId,
)

PlaceholderOrS3File = (
    PlaceholderUploadedFile | S3UploadedFileWithId | MissingS3UploadedFile
)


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
        try:
            return S3UploadedFileWithId(
                file_id=upload_data["id"],
                name=upload_data["name"],
                original_name=upload_data["original_name"],
                size=upload_data["size"],
            )
        except FileNotFoundError:
            return MissingS3UploadedFile(
                file_id=upload_data["id"],
                name=upload_data["name"],
                original_name=upload_data["original_name"],
                size=upload_data["size"],
            )
    else:
        return None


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

        if not raw_data:
            return []

        uploads: list[InitialFile] = json.loads(raw_data)
        return uploads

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
