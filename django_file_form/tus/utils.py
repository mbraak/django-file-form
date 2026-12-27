import base64
import hashlib
import os
import time
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from django.conf import settings
from django.core.cache import caches
from django.core.files import File
from django.core.files.storage import FileSystemStorage
from django.http import HttpResponse

from django_file_form import conf
from django_file_form.models import TemporaryUploadedFile, get_temp_storage_class

cache = caches[getattr(settings, "FILE_FORM_CACHE", "default")]

# Seconds after which a lock expires, e.g. when a worker dies while holding it
LOCK_TIMEOUT = 60


LOCK_POLL_INTERVAL = 0.1

# Key/value pairs from the Upload-Metadata header. The frontend sends filename, formId
# and fieldName; other keys are allowed.
UploadMetadata = dict[str, str]

# Cache keys of an upload, all prefixed with "tus-uploads/<resource_id>/":
# - filename: str
# - file_size: int
# - offset: int
# - metadata: UploadMetadata
# - expires: float (unix time)
# - lock: str (token of the request that holds the lock)


def acquire_lock(lock_key: str, token: str, wait: float) -> bool:
    deadline = time.monotonic() + wait

    while not cache.add(lock_key, token, LOCK_TIMEOUT):
        if time.monotonic() >= deadline:
            return False

        time.sleep(LOCK_POLL_INTERVAL)

    return True


@contextmanager
def lock_resource(resource_id: str, wait: float = 0) -> Iterator[bool]:
    """
    Lock an upload resource, so concurrent requests can't change it at the same time.

    Waits at most `wait` seconds for the lock. Yields True if the lock was acquired
    and False if the resource is still locked. Uses cache.add, which is atomic for
    the memcached, redis, database and local memory cache backends.
    """
    lock_key = f"tus-uploads/{resource_id}/lock"
    token = str(uuid.uuid4())

    if not acquire_lock(lock_key, token, wait):
        yield False
        return

    try:
        yield True
    finally:
        # Don't release a lock that expired and was acquired by another request
        if cache.get(lock_key) == token:
            cache.delete(lock_key)


def remove_resource_from_cache(resource_id: str) -> None:
    cache.delete_many(
        [
            f"tus-uploads/{resource_id}/file_size",
            f"tus-uploads/{resource_id}/filename",
            f"tus-uploads/{resource_id}/offset",
            f"tus-uploads/{resource_id}/metadata",
            f"tus-uploads/{resource_id}/expires",
        ]
    )


def create_uploaded_file_in_db(
    field_name: str | None,
    file_id: str,
    form_id: str,
    original_filename: str,
    uploaded_file: Path,
) -> None:
    values: dict[str, Any] = {
        "file_id": file_id,
        "form_id": form_id,
        "original_filename": original_filename,
    }

    if field_name:
        values["field_name"] = field_name

    if get_temp_storage_class() == FileSystemStorage and not getattr(
        settings, "FILE_FORM_ALWAYS_COPY_UPLOADED_FILE", False
    ):
        create_uploaded_file_in_db_with_move(values, uploaded_file)
    else:
        create_uploaded_file_in_db_with_copy(values, uploaded_file)


def create_uploaded_file_in_db_with_copy(
    values: dict[str, Any], uploaded_file: Path
) -> None:
    with open(uploaded_file, "rb") as fh:
        values["uploaded_file"] = File(file=fh, name=uploaded_file.name)
        TemporaryUploadedFile.objects.create(**values)

    os.remove(uploaded_file)


def create_uploaded_file_in_db_with_move(
    values: dict[str, Any], uploaded_file: Path
) -> None:
    values["uploaded_file"] = str(uploaded_file.relative_to(Path(settings.MEDIA_ROOT)))

    TemporaryUploadedFile.objects.create(**values)


tus_api_version = "1.0.0"
tus_api_version_supported = [
    "1.0.0",
]
tus_api_extensions = ["checksum", "creation", "expiration", "termination", "file-check"]
tus_checksum_algorithms = ["md5", "sha1", "sha256", "sha512"]


class InvalidChecksumHeader(ValueError):
    pass


def checksum_matches(upload_checksum: str, chunk: bytes) -> bool:
    """
    Check the Upload-Checksum header of a patch request ("<algorithm> <base64 digest>").

    Raises InvalidChecksumHeader if the header is malformed or the algorithm is not
    supported.
    """
    algorithm, _, encoded_digest = upload_checksum.strip().partition(" ")

    if algorithm not in tus_checksum_algorithms:
        # Escape the value, because this message is used in the log and in the response
        raise InvalidChecksumHeader(f"Unsupported checksum algorithm: {algorithm!r}")

    chunk_hash = hashlib.new(algorithm, chunk)

    try:
        digest = base64.b64decode(encoded_digest, validate=True)
    except ValueError as e:
        # binascii.Error, or a plain ValueError for non-ascii characters
        raise InvalidChecksumHeader("Invalid checksum") from e

    if len(digest) != chunk_hash.digest_size:
        raise InvalidChecksumHeader("Invalid checksum")

    return chunk_hash.digest() == digest


def get_tus_response() -> HttpResponse:
    response = HttpResponse()
    response["Tus-Resumable"] = tus_api_version
    response["Tus-Version"] = ",".join(tus_api_version_supported)
    response["Tus-Extension"] = ",".join(tus_api_extensions)
    response["Tus-Checksum-Algorithm"] = ",".join(tus_checksum_algorithms)

    max_upload_size = conf.get_max_upload_size()
    if max_upload_size is not None:
        response["Tus-Max-Size"] = str(max_upload_size)

    response["Cache-Control"] = "no-store"

    return response
