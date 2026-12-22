from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from django.core.files.uploadedfile import UploadedFile
from django.utils.datastructures import MultiValueDict

from .base_upload_widget import BaseUploadWidget
from .form_data import FormData


class UploadWidget(BaseUploadWidget):
    def value_from_datadict(
        self,
        data: Mapping[str, Any],
        files: MultiValueDict[str, UploadedFile[Any]],
        prefixed_field_name: str,
    ) -> Any:
        upload = super().value_from_datadict(data, files, prefixed_field_name)

        if upload:
            # Uploaded Tus file
            return upload
        else:
            form_data = FormData(data, prefixed_field_name)

            if form_data.s3_and_placeholder_uploads:
                return form_data.s3_and_placeholder_uploads[0]
            elif form_data.has_existing_uploads:
                # No changes
                return None
            else:
                # Remove file
                return False
