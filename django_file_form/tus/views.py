import base64
import logging
import time
import uuid
from functools import wraps
from pathlib import Path

from django.http import HttpRequest, HttpResponse, HttpResponseBase
from django.utils._os import safe_join, to_path
from django.utils.http import http_date
from django.views.decorators.http import require_http_methods

from django_file_form import conf
from django_file_form.django_util import P, View, get_upload_path, permission_required
from django_file_form.models import TemporaryUploadedFile

from .utils import (
    InvalidChecksumHeader,
    UploadMetadata,
    cache,
    checksum_matches,
    create_uploaded_file_in_db,
    get_tus_response,
    lock_resource,
    remove_resource_from_cache,
    tus_api_version_supported,
)

# Don't log the metadata of an upload: the filename can have private data, and the form id
# gives access to the uploaded files. Log other data from the request with !r; that escapes
# newlines and control characters, so a user can't add fake lines to the log.
logger = logging.getLogger(__name__)

# Seconds a delete request waits for a lock held by a patch request
DELETE_LOCK_WAIT = 5

# Maximum lengths of the Upload-Metadata values that are saved in a TemporaryUploadedFile
METADATA_MAX_LENGTHS = {
    "fieldName": TemporaryUploadedFile._meta.get_field("field_name").max_length,
    "filename": TemporaryUploadedFile._meta.get_field("original_filename").max_length,
    "formId": TemporaryUploadedFile._meta.get_field("form_id").max_length,
}


def check_tus_resumable(request: HttpRequest) -> HttpResponse | None:
    """
    Return an error response if the request doesn't use a supported tus version
    """
    tus_resumable = request.META.get("HTTP_TUS_RESUMABLE")

    if tus_resumable in tus_api_version_supported:
        return None

    logger.warning(f"TUS request with unsupported Tus-Resumable={tus_resumable!r}")
    response = get_tus_response()
    response.status_code = 412  # HTTP 412 Precondition Failed
    response.reason_phrase = "Unsupported tus version"
    return response


def handle_options(view: View[P]) -> View[P]:
    """
    Respond to an OPTIONS request with the configuration of the tus server.

    An OPTIONS request doesn't need to be logged in and doesn't include a
    Tus-Resumable header.
    """

    @wraps(view)
    def wrapper(
        request: HttpRequest, /, *args: P.args, **kwargs: P.kwargs
    ) -> HttpResponseBase:
        if request.method == "OPTIONS":
            response = get_tus_response()
            response.status_code = 204
            return response

        return view(request, *args, **kwargs)

    return wrapper


def parse_upload_metadata(upload_metadata: str) -> UploadMetadata:
    """
    Parse an Upload-Metadata header: comma separated pairs of a key and an optional
    base64 encoded value. Raises ValueError if a value isn't valid base64 or utf-8.
    """
    metadata: UploadMetadata = {}

    if upload_metadata:
        for kv in upload_metadata.split(","):
            # The value is optional, e.g. "is_confidential"
            key, _, value = kv.partition(" ")
            # binascii.Error and UnicodeDecodeError are subclasses of ValueError
            metadata[key] = base64.b64decode(value, validate=True).decode("utf-8")

    return metadata


def get_metadata_error(metadata: UploadMetadata) -> str | None:
    """
    Return an error message if a value can't be saved in a TemporaryUploadedFile
    """
    for key, max_length in METADATA_MAX_LENGTHS.items():
        value = metadata.get(key, "")

        if max_length is not None and len(value) > max_length:
            return f"{key} in Upload-Metadata is too long"

        # PostgreSQL can't save a NUL character
        if "\0" in value:
            return f"Invalid {key} in Upload-Metadata"

    return None


def parse_non_negative_int(value: str) -> int | None:
    """
    Parse the value of an Upload-Length or Upload-Offset header. Returns None if it
    isn't a non-negative integer.
    """
    # int also accepts values such as "+3", " 3" and "1_000"
    if not value.isascii() or not value.isdigit():
        return None

    try:
        return int(value)
    except ValueError:
        # Python limits the number of digits; see sys.set_int_max_str_digits
        return None


@require_http_methods(["OPTIONS", "POST"])
@handle_options
@permission_required
def start_upload(request: HttpRequest) -> HttpResponse:
    error_response = check_tus_resumable(request)
    if error_response:
        return error_response

    response = get_tus_response()

    try:
        metadata = parse_upload_metadata(request.META.get("HTTP_UPLOAD_METADATA", ""))
    except ValueError:
        logger.info("TUS post invalid Upload-Metadata")
        response.status_code = 400
        response.reason_phrase = "Invalid Upload-Metadata"
        return response

    upload_length = request.META.get("HTTP_UPLOAD_LENGTH", "")
    file_size = parse_non_negative_int(upload_length)

    # The length is required; deferring the length is not supported
    if file_size is None:
        logger.info(f"TUS post invalid Upload-Length={upload_length!r}")
        response.status_code = 400
        response.reason_phrase = "Missing or invalid Upload-Length"
        return response

    # The form ID is needed to create the uploaded file record
    if not metadata.get("formId"):
        logger.info("TUS post without formId in Upload-Metadata")
        response.status_code = 400
        response.reason_phrase = "Missing formId in Upload-Metadata"
        return response

    # The filename is needed to create the uploaded file record
    if not metadata.get("filename"):
        logger.info("TUS post without filename in Upload-Metadata")
        response.status_code = 400
        response.reason_phrase = "Missing filename in Upload-Metadata"
        return response

    # Check the values now, instead of failing when the record is created after the
    # whole file has been uploaded
    metadata_error = get_metadata_error(metadata)
    if metadata_error:
        logger.info(f"TUS post {metadata_error}")
        response.status_code = 400
        response.reason_phrase = metadata_error
        return response

    max_upload_size = conf.get_max_upload_size()
    if max_upload_size is not None and file_size > max_upload_size:
        logger.info(
            f"TUS post Upload-Length={file_size} exceeds maximum size {max_upload_size}"
        )
        response.status_code = 413  # HTTP 413 Content Too Large
        response.reason_phrase = "Upload-Length exceeds the maximum upload size"
        return response

    resource_id = str(uuid.uuid4())
    logger.info(f"TUS post resource_id={resource_id} Upload-Length={file_size}")

    # The upload expires when its data is removed from the cache
    expires = time.time() + conf.CACHE_TIMEOUT

    cache.add(
        f"tus-uploads/{resource_id}/filename",
        metadata["filename"],
        conf.CACHE_TIMEOUT,
    )
    cache.add(f"tus-uploads/{resource_id}/file_size", file_size, conf.CACHE_TIMEOUT)
    cache.add(f"tus-uploads/{resource_id}/offset", 0, conf.CACHE_TIMEOUT)
    cache.add(f"tus-uploads/{resource_id}/metadata", metadata, conf.CACHE_TIMEOUT)
    cache.add(f"tus-uploads/{resource_id}/expires", expires, conf.CACHE_TIMEOUT)

    upload_file_path = to_path(safe_join(get_upload_path(), resource_id))

    try:
        with upload_file_path.open("wb"):
            pass
    except OSError as e:
        logger.error(
            f"Unable to create file: {e}",
            exc_info=True,
            extra={
                "request": request,
            },
        )
        response.status_code = 500
        return response

    response.status_code = 201
    response["Location"] = f"{request.get_full_path()}{resource_id}"
    response["ResourceId"] = resource_id

    if file_size == 0:
        # A tus client doesn't send a patch request for an empty file, so the upload
        # is already finished
        finish_upload(resource_id, metadata, upload_file_path)
    else:
        response["Upload-Expires"] = http_date(expires)

    return response


@require_http_methods(["DELETE", "HEAD", "OPTIONS", "PATCH"])
@handle_options
@permission_required
def handle_upload(request: HttpRequest, resource_id: uuid.UUID) -> HttpResponse:
    error_response = check_tus_resumable(request)
    if error_response:
        return error_response

    if request.method == "DELETE":
        return cancel_upload(str(resource_id))
    if request.method == "HEAD":
        return upload_info(str(resource_id))
    else:  # PATCH; OPTIONS is handled by handle_options and other methods are rejected
        return upload_part(request, str(resource_id))


def upload_info(resource_id: str) -> HttpResponse:
    logger.info(f"TUS head resource_id={resource_id}")

    response = get_tus_response()

    offset: int | None = cache.get(f"tus-uploads/{resource_id}/offset")
    file_size: int | None = cache.get(f"tus-uploads/{resource_id}/file_size")
    if offset is None:
        logger.info("TUS head resource not found")
        response.status_code = 404
        return response

    else:
        response.status_code = 200
        response["Upload-Offset"] = str(offset)
        response["Upload-Length"] = str(file_size)

    return response


def upload_part(request: HttpRequest, resource_id: str) -> HttpResponse:
    if request.content_type != "application/offset+octet-stream":
        logger.info(
            f"TUS patch resource_id={resource_id} unsupported Content-Type={request.content_type!r}"
        )
        response = get_tus_response()
        response.status_code = 415  # HTTP 415 Unsupported Media Type
        return response

    # Without an Upload-Offset header the offset is 0
    upload_offset = request.META.get("HTTP_UPLOAD_OFFSET", "0")

    file_offset = parse_non_negative_int(upload_offset)

    if file_offset is None:
        logger.info(
            f"TUS patch resource_id={resource_id} invalid Upload-Offset={upload_offset!r}"
        )
        response = get_tus_response()
        response.status_code = 400
        response.reason_phrase = "Invalid Upload-Offset"
        return response

    # Read the body before locking, so the lock isn't held while receiving the data
    chunk = request.body

    upload_checksum = request.META.get("HTTP_UPLOAD_CHECKSUM")
    if upload_checksum is not None:
        error_response = check_chunk(resource_id, upload_checksum, chunk)
        if error_response:
            return error_response

    with lock_resource(resource_id) as locked:
        if not locked:
            logger.info(f"TUS patch resource_id={resource_id} is locked")
            response = get_tus_response()
            response.status_code = 423  # HTTP 423 Locked
            return response

        return write_chunk(resource_id, file_offset, chunk)


def check_chunk(
    resource_id: str, upload_checksum: str, chunk: bytes
) -> HttpResponse | None:
    """
    Return an error response if the chunk doesn't match the Upload-Checksum header
    """
    try:
        if checksum_matches(upload_checksum, chunk):
            return None
    except InvalidChecksumHeader as e:
        logger.info(f"TUS patch resource_id={resource_id} {e}")
        response = get_tus_response()
        response.status_code = 400
        response.reason_phrase = str(e)
        return response

    logger.info(f"TUS patch resource_id={resource_id} checksum mismatch")
    response = get_tus_response()
    response.status_code = 460
    response.reason_phrase = "Checksum Mismatch"
    return response


def write_chunk(resource_id: str, file_offset: int, chunk: bytes) -> HttpResponse:
    response = get_tus_response()

    filename: str | None = cache.get(f"tus-uploads/{resource_id}/filename")
    metadata: UploadMetadata | None = cache.get(f"tus-uploads/{resource_id}/metadata")
    offset: int | None = cache.get(f"tus-uploads/{resource_id}/offset")

    upload_file_path = to_path(safe_join(get_upload_path(), resource_id))
    if filename is None or metadata is None or not upload_file_path.exists():
        response.status_code = 410
        return response

    expires: float | None = cache.get(f"tus-uploads/{resource_id}/expires")
    if expires is not None:
        response["Upload-Expires"] = http_date(expires)

    if file_offset != offset:  # check to make sure we're in sync
        response.status_code = 409  # HTTP 409 Conflict
        return response

    file_size: int | None = cache.get(f"tus-uploads/{resource_id}/file_size")

    if file_size is None:
        response.status_code = 404
        return response

    if file_offset + len(chunk) > file_size:
        logger.info(
            f"TUS patch resource_id={resource_id} exceeds Upload-Length={file_size}"
        )
        response.status_code = 413  # HTTP 413 Content Too Large
        return response

    logger.info(f"TUS patch resource_id={resource_id} offset={offset}")

    try:
        with upload_file_path.open("r+b") as file:
            file.seek(file_offset)
            file.write(chunk)
    except OSError:
        response.status_code = 500
        return response

    try:
        new_offset: int = cache.incr(f"tus-uploads/{resource_id}/offset", len(chunk))
    except ValueError:
        response.status_code = 404
        return response

    response["Upload-Offset"] = str(new_offset)
    response.status_code = 204

    if file_size == new_offset:
        finish_upload(resource_id, metadata, upload_file_path)
        del response["Upload-Expires"]

    return response


def finish_upload(
    resource_id: str, metadata: UploadMetadata, upload_file_path: Path
) -> None:
    # Create the record before removing the upload from the cache, so the file is
    # never without both (see delete_unused_files)
    create_uploaded_file_in_db(
        field_name=metadata.get("fieldName"),
        file_id=resource_id,
        # start_upload rejects an upload without formId or filename
        form_id=metadata["formId"],
        original_filename=metadata["filename"],
        uploaded_file=upload_file_path,
    )

    remove_resource_from_cache(resource_id)


def cancel_upload(resource_id: str) -> HttpResponse:
    logger.info(f"TUS delete resource_id={resource_id}")

    # The client sends the delete right after aborting a patch, which may still be
    # writing its chunk. So wait for the lock instead of failing immediately.
    with lock_resource(resource_id, wait=DELETE_LOCK_WAIT) as locked:
        if not locked:
            logger.info(f"TUS delete resource_id={resource_id} is locked")
            response = get_tus_response()
            response.status_code = 423  # HTTP 423 Locked
            return response

        return delete_upload(resource_id)


def delete_upload(resource_id: str) -> HttpResponse:
    # Only delete the file of a known upload, because the directory can also contain
    # other files. An unfinished upload is in the cache; a finished upload has a record.
    if cache.get(f"tus-uploads/{resource_id}/offset") is not None:
        upload_file_path = to_path(safe_join(get_upload_path(), resource_id))
        upload_file_path.unlink(missing_ok=True)

    remove_resource_from_cache(resource_id)

    uploaded_file = TemporaryUploadedFile.objects.try_get(file_id=resource_id)

    if uploaded_file:
        # This also deletes the file
        uploaded_file.delete()

    # The response is the same for an unknown upload, because it can be expired or
    # already deleted
    response = get_tus_response()
    response.status_code = 204
    return response
