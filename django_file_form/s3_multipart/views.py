import json
import logging
from collections.abc import Mapping
from functools import wraps
from typing import Any, TypedDict

from botocore.exceptions import ClientError
from django.http import HttpRequest, HttpResponseBase, JsonResponse
from django.views.decorators.http import require_GET, require_http_methods, require_POST

from django_file_form.django_util import P, View, permission_required
from django_file_form.signature import sign_s3_file

from .utils import file_form_upload_dir, get_available_name, get_storage

logger = logging.getLogger(__name__)


# Json request bodies sent by createMultipartUpload and completeMultipartUpload in
# frontend/src/uploads/s3_utils.ts; keep these in sync with them


class CreateUploadRequest(TypedDict):
    contentType: str
    filename: str
    s3UploadDir: str | None


class UploadedPart(TypedDict):
    ETag: str
    PartNumber: int


class CompleteUploadRequest(TypedDict):
    parts: list[UploadedPart]


class InvalidRequest(Exception):
    """The request isn't what the frontend sends, e.g. the json is invalid"""

    def __init__(self, message: str) -> None:
        super().__init__(message)
        # The message that is sent to the client; it never contains exception details
        self.message = message


def bad_request_if_invalid(view: View[P]) -> View[P]:
    """Return a json 400 response if the view raises InvalidRequest"""

    @wraps(view)
    def wrapper(
        request: HttpRequest, /, *args: P.args, **kwargs: P.kwargs
    ) -> HttpResponseBase:
        try:
            return view(request, *args, **kwargs)
        except InvalidRequest as e:
            logger.info(f"Invalid S3 upload request: {e.message}")
            return JsonResponse({"status": e.message}, status=400)

    return wrapper


def not_found_if_no_such_upload(view: View[P]) -> View[P]:
    """
    Return a json 404 response if S3 doesn't know the upload id, e.g. because the
    upload was already aborted or completed
    """

    @wraps(view)
    def wrapper(
        request: HttpRequest, /, *args: P.args, **kwargs: P.kwargs
    ) -> HttpResponseBase:
        try:
            return view(request, *args, **kwargs)
        except ClientError as e:
            if e.response.get("Error", {}).get("Code") != "NoSuchUpload":
                raise

            logger.info(f"S3 upload not found: {str(e)!r}")
            return JsonResponse({"status": "Upload not found"}, status=404)

    return wrapper


def get_json_object(request: HttpRequest) -> dict[str, Any]:
    try:
        data = json.loads(request.body)
    except (RecursionError, ValueError) as e:
        # RecursionError: the json is nested too deeply
        raise InvalidRequest("Invalid json") from e

    if not isinstance(data, dict):
        raise InvalidRequest("Expected a json object")

    return data


def get_string(data: Mapping[str, Any], key: str) -> str:
    value = data.get(key)

    if not isinstance(value, str):
        raise InvalidRequest(f"Missing or invalid {key}")

    return value


def parse_create_upload_request(request: HttpRequest) -> CreateUploadRequest:
    data = get_json_object(request)

    filename = get_string(data, "filename")
    if not filename:
        raise InvalidRequest("Missing or invalid filename")

    # The upload dir is optional
    s3_upload_dir = data.get("s3UploadDir")
    if s3_upload_dir is not None and not isinstance(s3_upload_dir, str):
        raise InvalidRequest("Missing or invalid s3UploadDir")

    return {
        "contentType": get_string(data, "contentType"),
        "filename": filename,
        "s3UploadDir": s3_upload_dir,
    }


def parse_uploaded_part(part: Any) -> UploadedPart:
    if (
        not isinstance(part, dict)
        or not isinstance(part.get("ETag"), str)
        # bool is a subclass of int
        or not isinstance(part.get("PartNumber"), int)
        or isinstance(part.get("PartNumber"), bool)
    ):
        raise InvalidRequest("Missing or invalid parts")

    return {"ETag": part["ETag"], "PartNumber": part["PartNumber"]}


def parse_complete_upload_request(request: HttpRequest) -> CompleteUploadRequest:
    parts = get_json_object(request).get("parts")

    # S3 needs at least one part to complete an upload
    if not isinstance(parts, list) or not parts:
        raise InvalidRequest("Missing or invalid parts")

    return {"parts": [parse_uploaded_part(part) for part in parts]}


@require_POST
@permission_required
@bad_request_if_invalid
def create_upload(request: HttpRequest) -> JsonResponse:
    logger.info("Create upload")

    json_body = parse_create_upload_request(request)
    storage = get_storage()
    client = storage.connection.meta.client
    bucket_name = storage.bucket_name
    filename = json_body["filename"]
    s3_upload_dir = json_body["s3UploadDir"]
    key = get_available_name(
        client,
        bucket_name,
        file_form_upload_dir()
        + ("/" + s3_upload_dir if s3_upload_dir else "")
        + "/"
        + filename,
    )
    content_type = json_body["contentType"]
    response = client.create_multipart_upload(
        Bucket=bucket_name,
        Key=key,
        ContentType=content_type,
    )
    return JsonResponse({"key": response["Key"], "uploadId": response["UploadId"]})


@require_http_methods(["DELETE"])
@permission_required
@bad_request_if_invalid
@not_found_if_no_such_upload
def abort_upload(request: HttpRequest, upload_id: str) -> JsonResponse:
    logger.info("Abort upload")
    key = get_string(request.GET, "key")
    storage = get_storage()
    client = storage.connection.meta.client
    bucket_name = storage.bucket_name

    client.abort_multipart_upload(
        Bucket=bucket_name,
        Key=key,
        UploadId=upload_id,
    )
    return JsonResponse({})


@require_GET
@permission_required
@bad_request_if_invalid
def sign_upload_part(
    request: HttpRequest, upload_id: str, part_number: int
) -> JsonResponse:
    logger.info("Generate presigned url")

    key = get_string(request.GET, "key")
    storage = get_storage()
    client = storage.connection.meta.client
    bucket_name = storage.bucket_name
    response = client.generate_presigned_url(
        ClientMethod="upload_part",
        Params={
            "Bucket": bucket_name,
            "Key": key,
            "UploadId": upload_id,
            "Body": "",
            "PartNumber": part_number,
        },
        ExpiresIn=3600,
    )
    return JsonResponse({"url": response})


@require_POST
@permission_required
@bad_request_if_invalid
@not_found_if_no_such_upload
def complete_upload(request: HttpRequest, upload_id: str) -> JsonResponse:
    logger.info("Complete upload")

    key = get_string(request.GET, "key")
    parts = parse_complete_upload_request(request)["parts"]
    storage = get_storage()
    client = storage.connection.meta.client
    bucket_name = storage.bucket_name
    response = client.complete_multipart_upload(
        Bucket=bucket_name,
        Key=key,
        UploadId=upload_id,
        MultipartUpload={"Parts": parts},
    )
    return JsonResponse(
        {
            "location": response["Location"],
            # The form only accepts a file with this signature
            "signature": sign_s3_file(key, response["ETag"]),
        }
    )
