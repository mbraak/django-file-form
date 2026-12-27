import os
import re

from django.utils.crypto import get_random_string
from storages.backends.s3boto3 import S3Boto3Storage
from storages.utils import setting


def lookup_env(names: list[str]) -> str | None:
    """
    Look up for names in environment. Returns the first element
    found.
    """
    for name in names:
        value = os.environ.get(name)
        if value:
            return value

    return None


def get_bucket_name() -> str | None:
    return setting("AWS_STORAGE_BUCKET_NAME") or lookup_env(
        ["DJANGO_AWS_STORAGE_BUCKET_NAME"]
    )


def get_endpoint_url() -> str | None:
    return setting("AWS_S3_ENDPOINT_URL") or lookup_env(
        ["AWS_S3_ENDPOINT_URL", "AWS_ENDPOINT_URL"]
    )


def file_form_upload_dir() -> str:
    upload_dir: str = setting("FILE_FORM_UPLOAD_DIR", "temp_uploads")
    return upload_dir


def get_storage() -> S3Boto3Storage:
    """
    Return an S3 storage configured from the django-storages settings.

    The bucket and endpoint additionally fall back to the environment
    variables DJANGO_AWS_STORAGE_BUCKET_NAME and AWS_S3_ENDPOINT_URL.

    A new storage is created on each call so that changed settings are
    picked up. Its boto3 session is not shared with other storages.
    """
    return S3Boto3Storage(
        bucket_name=get_bucket_name(), endpoint_url=get_endpoint_url()
    )


DEFAULT_CONTENT_TYPE = "application/octet-stream"

# A type or subtype, such as "image" or "svg+xml"
CONTENT_TYPE_NAME = re.compile(r"[a-z0-9][a-z0-9!#$&^_.+-]*")

# A browser can run scripts in a file with one of these types, or guess the type from the
# content of the file. See also is_unsafe_content_type.
UNSAFE_CONTENT_TYPES = {
    "application/unknown",
    "application/xml",
    "text/html",
    "text/xml",
    "text/xsl",
    "unknown/unknown",
}

# For example, text/javascript, application/x-javascript and text/javascript1.5
SCRIPT_NAMES = ("ecmascript", "javascript", "jscript", "livescript")


def is_unsafe_content_type(main_type: str, subtype: str) -> bool:
    return (
        f"{main_type}/{subtype}" in UNSAFE_CONTENT_TYPES
        or main_type == "multipart"
        # For example, image/svg+xml
        or subtype.endswith("+xml")
        or any(name in subtype for name in SCRIPT_NAMES)
    )


def get_safe_content_type(content_type: str) -> str:
    """
    Return the content type for an uploaded file. The type comes from the browser, so a
    user could upload a web page with scripts. That is a risk if the files in the bucket
    are served from a trusted domain.

    The result has no parameters, such as the charset.
    """
    media_type = content_type.partition(";")[0].strip().lower()

    main_type, _, subtype = media_type.partition("/")

    # Browsers also guess the type if it's invalid. A comma isn't allowed, because
    # browsers can use the last type of a list.
    if not CONTENT_TYPE_NAME.fullmatch(main_type) or not CONTENT_TYPE_NAME.fullmatch(
        subtype
    ):
        return DEFAULT_CONTENT_TYPE

    if is_unsafe_content_type(main_type, subtype):
        return DEFAULT_CONTENT_TYPE

    return media_type


def create_key(filename: str, s3_upload_dir: str | None) -> str:
    """
    Return a new key for an uploaded file.

    The random directory makes the key unique. It isn't enough to check that the key is
    not in the bucket: a file is only there after its upload is completed, so another
    upload that is started earlier could still overwrite it.
    """
    directories = [file_form_upload_dir()]

    if s3_upload_dir:
        directories.append(s3_upload_dir)

    return "/".join([*directories, get_random_string(22), filename])
