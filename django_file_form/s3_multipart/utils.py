import os
from typing import Any

from botocore.exceptions import ClientError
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


def exists(client: Any, bucket_name: str, name: str) -> bool:
    """
    Check if key already exists in bucket. client is a boto3 S3 client.

    Code adapted from storage.backends.s3boto3
    """
    try:
        client.head_object(Bucket=bucket_name, Key=name)
        return True
    except ClientError:
        return False


def get_alternative_name(file_root: str, file_ext: str) -> str:
    """
    Return an alternative filename, by adding an underscore and a random 7
    character alphanumeric string (before the file extension, if one
    exists) to the filename.

    Code adapted from django.storage.get_alternative_name
    """
    return f"{file_root}_{get_random_string(7)}{file_ext}"


def get_available_name(client: Any, bucket_name: str, name: str) -> str:
    """
    Return a filename that's free on the target storage system and
    available for new content to be written to.

    Code adapted from django.storage.get_available_name
    """
    dir_name, file_name = os.path.split(name)
    file_root, file_ext = os.path.splitext(file_name)
    # If the filename already exists, generate an alternative filename
    # until it doesn't exist.
    while exists(client, bucket_name, name):
        # file_ext includes the dot.
        name = os.path.join(dir_name, get_alternative_name(file_root, file_ext))

    return name
