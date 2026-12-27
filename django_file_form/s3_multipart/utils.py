import os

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
