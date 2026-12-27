from django.core.signing import BadSignature, Signer

SALT = "django_file_form.s3_upload"


def _normalize_etag(etag: str | None) -> str:
    # The quotes are part of the ETag, but not every S3 server returns them
    return (etag or "").strip('"')


def sign_s3_file(key: str, etag: str | None) -> str:
    """
    Sign a file in the bucket, so the form can check that the server gave the browser
    access to it. Otherwise, a user could submit the key of any file in the bucket.

    The ETag identifies the content. Without it, the signature would also be valid for
    a file of someone else that is later uploaded with the same key.
    """
    return Signer(salt=SALT).sign_object({"key": key, "etag": _normalize_etag(etag)})


def get_signed_etag(key: str, signature: object) -> str | None:
    """Returns None if the signature isn't valid for this key"""
    if not isinstance(signature, str):
        return None

    try:
        data = Signer(salt=SALT).unsign_object(signature)
    except BadSignature:
        return None

    if data["key"] != key:
        return None

    etag: str = data["etag"]
    return etag


def is_same_etag(etag: str | None, signed_etag: str) -> bool:
    return _normalize_etag(etag) == signed_etag
