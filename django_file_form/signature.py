"""
Signatures for the uploads in the '<field>-uploads' input. The browser sends them back,
so the form can check that the data comes from the server and isn't changed by the user.
"""

from typing import Any

from django.core.signing import BadSignature, Signer

PLACEHOLDER_SALT = "django_file_form.placeholder"
S3_SALT = "django_file_form.s3_upload"


def _unsign(signature: object, salt: str) -> Any:
    """Returns None if the signature isn't valid"""
    if not isinstance(signature, str):
        return None

    try:
        return Signer(salt=salt).unsign_object(signature)
    except (BadSignature, UnicodeEncodeError):
        # UnicodeEncodeError: the json has an invalid character, such as "\ud800"
        return None


def sign_placeholder(file_id: int | str, name: str, size: int) -> str:
    return Signer(salt=PLACEHOLDER_SALT).sign_object(
        {"id": file_id, "name": name, "size": size}
    )


def is_valid_placeholder(upload: dict[str, Any]) -> bool:
    """Is this a placeholder from the server, with the same id, name and size?"""
    data = _unsign(upload.get("signature"), PLACEHOLDER_SALT)

    return data is not None and all(
        upload.get(key) == value for key, value in data.items()
    )


def _normalize_etag(etag: str | None) -> str:
    # The quotes are part of the ETag, but not every S3 server returns them
    return (etag or "").strip('"')


def sign_s3_file(key: str, etag: str | None) -> str:
    """
    Sign a file in the bucket. Without a signature, a user could submit the key of any
    file in the bucket.

    The ETag identifies the content. Without it, the signature would also be valid for
    a file of someone else that is later uploaded with the same key.
    """
    return Signer(salt=S3_SALT).sign_object({"key": key, "etag": _normalize_etag(etag)})


def get_signed_etag(key: str, signature: object) -> str | None:
    """Returns None if the signature isn't valid for this key"""
    data = _unsign(signature, S3_SALT)

    if data is None or data["key"] != key:
        return None

    etag: str = data["etag"]
    return etag


def is_same_etag(etag: str | None, signed_etag: str) -> bool:
    return _normalize_etag(etag) == signed_etag
