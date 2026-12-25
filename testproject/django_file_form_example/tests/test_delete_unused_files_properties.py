"""
Property based test for delete_unused_files; see https://hypothesis.readthedocs.io
"""

import os
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import mock

from django.test import override_settings
from hypothesis import given, settings
from hypothesis import strategies as st
from hypothesis.extra.django import TestCase

from django_file_form import conf
from django_file_form.models import TemporaryUploadedFile
from django_file_form.tus.utils import create_uploaded_file_in_db_with_move
from django_file_form_example.tests.utils.property_testing import get_max_examples

NOW = datetime(2026, 1, 15, 12, tzinfo=UTC)
HOUR = 3600
DAY = 24 * HOUR

cache_timeouts = st.sampled_from([HOUR, DAY, 7 * DAY])

# In seconds; often around the moment that a record or an upload expires
ages = st.integers(0, 10 * DAY) | st.builds(
    lambda age, difference: age + difference, cache_timeouts, st.integers(-1, 1)
)


@dataclass(frozen=True)
class UnfinishedUpload:
    """A file without a record. The age is the time since it was last changed."""

    file_age: int

    def is_expired(self, cache_timeout, seconds=0):
        return self.file_age + seconds >= cache_timeout


@dataclass(frozen=True)
class FinishedUpload:
    """A file with a record. The file can be missing from the storage."""

    file_age: int
    has_file: bool
    record_age: int

    def is_expired(self, _cache_timeout, seconds=0):
        return self.record_age + seconds >= DAY


uploads_strategy = st.lists(
    st.builds(UnfinishedUpload, file_age=ages)
    | st.builds(FinishedUpload, file_age=ages, has_file=st.booleans(), record_age=ages),
    max_size=6,
)


class DeleteUnusedFilesPropertyTests(TestCase):
    def create_upload(self, upload_path, name, upload):
        path = upload_path.joinpath(name)
        path.write_bytes(b"abc")
        modified = NOW.timestamp() - upload.file_age
        os.utime(path, (modified, modified))

        if isinstance(upload, FinishedUpload):
            create_uploaded_file_in_db_with_move(
                {
                    "created": NOW - timedelta(seconds=upload.record_age),
                    "file_id": name,
                    "form_id": "form1",
                    "original_filename": "test.txt",
                },
                path,
            )

            if not upload.has_file:
                path.unlink()

    def check_uploads(self, upload_path, uploads):
        """Check that there are only files and records for these uploads"""
        self.assertCountEqual(
            [path.name for path in upload_path.iterdir()],
            [
                name
                for name, upload in uploads.items()
                if isinstance(upload, UnfinishedUpload) or upload.has_file
            ],
        )
        self.assertCountEqual(
            TemporaryUploadedFile.objects.values_list("file_id", flat=True),
            [
                name
                for name, upload in uploads.items()
                if isinstance(upload, FinishedUpload)
            ],
        )

    @settings(deadline=None, max_examples=get_max_examples(200))
    @given(
        cache_timeout=cache_timeouts,
        upload_dir=st.sampled_from(["temp_uploads", "./temp_uploads", "absolute"]),
        seconds_later=st.integers(0, 10 * DAY),
        upload_list=uploads_strategy,
    )
    def test_delete_unused_files(
        self, cache_timeout, seconds_later, upload_dir, upload_list
    ):
        uploads = {f"upload{i}": upload for i, upload in enumerate(upload_list)}
        manager = TemporaryUploadedFile.objects

        with TemporaryDirectory() as media_root:
            upload_path = Path(media_root).joinpath("temp_uploads")
            upload_path.mkdir()

            with (
                override_settings(
                    FILE_FORM_UPLOAD_DIR=(
                        str(upload_path) if upload_dir == "absolute" else upload_dir
                    ),
                    MEDIA_ROOT=media_root,
                ),
                mock.patch.object(conf, "CACHE_TIMEOUT", cache_timeout),
            ):
                for name, upload in uploads.items():
                    self.create_upload(upload_path, name, upload)

                # The second time is later, when more uploads can be expired
                for seconds in [0, seconds_later]:
                    now = NOW + timedelta(seconds=seconds)
                    expired = [
                        name
                        for name, upload in uploads.items()
                        if upload.is_expired(cache_timeout, seconds)
                    ]

                    # A dry run doesn't delete anything
                    self.assertCountEqual(
                        manager.delete_unused_files(delete=False, now=now), expired
                    )
                    self.check_uploads(upload_path, uploads)

                    self.assertCountEqual(manager.delete_unused_files(now=now), expired)
                    for name in expired:
                        del uploads[name]
                    self.check_uploads(upload_path, uploads)

                    # Everything is deleted at once
                    self.assertEqual(manager.delete_unused_files(now=now), [])
