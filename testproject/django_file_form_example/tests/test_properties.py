"""Property based tests; see https://hypothesis.readthedocs.io"""

import base64
import contextlib
import hashlib
import json

from django.test import Client, RequestFactory, SimpleTestCase, TestCase
from hypothesis import example, given, settings
from hypothesis import strategies as st
from hypothesis.stateful import (
    Bundle,
    RuleBasedStateMachine,
    initialize,
    invariant,
    rule,
    run_state_machine_as_test,
)

from django_file_form.django_util import get_upload_path
from django_file_form.models import TemporaryUploadedFile
from django_file_form.s3_multipart.views import (
    InvalidRequest,
    parse_complete_upload_request,
    parse_create_upload_request,
)
from django_file_form.tus.utils import (
    InvalidChecksumHeader,
    cache,
    checksum_matches,
    tus_checksum_algorithms,
)
from django_file_form.tus.views import parse_non_negative_int, parse_upload_metadata
from django_file_form.uploaded_file import PlaceholderUploadedFile
from django_file_form.widgets.form_data import FormData, parse_uploads
from django_file_form_example.tests.utils.property_testing import get_max_examples
from django_file_form_example.tests.utils.test_utils import remove_test_files

CACHE_KEYS = ["expires", "file_size", "filename", "metadata", "offset"]

# Names that can be saved in the database: no NUL or surrogate characters
names = st.text(
    st.characters(exclude_categories=["Cs"], exclude_characters="\0"),
    min_size=1,
    max_size=50,
)

json_values = st.recursive(
    st.none() | st.booleans() | st.integers() | st.floats() | st.text(),
    lambda children: (
        st.lists(children, max_size=5)
        | st.dictionaries(st.text(), children, max_size=5)
    ),
    max_leaves=10,
)


def json_objects_with(*keys):
    """Objects that look like valid data, but some keys are missing or invalid"""
    return st.dictionaries(st.sampled_from(keys), json_values)


# No 's3' type, because that reads the file from the bucket
upload_like_values = st.lists(
    st.fixed_dictionaries(
        {},
        optional={
            "type": st.sampled_from(["existing", "placeholder", "tus"]) | json_values,
            "id": st.text() | json_values,
            "name": st.text() | json_values,
            "size": st.integers() | json_values,
        },
    ),
    max_size=3,
)

raw_json = st.text() | (json_values | upload_like_values).map(json.dumps)


def encode_base64(value):
    return base64.b64encode(value).decode("ascii")


def encode_checksum(algorithm, data):
    return f"{algorithm} {encode_base64(hashlib.new(algorithm, data).digest())}"


class TusHeaderTests(SimpleTestCase):
    @given(st.integers(min_value=0))
    def test_non_negative_int_round_trip(self, value):
        self.assertEqual(parse_non_negative_int(str(value)), value)

    @given(st.text() | st.from_regex(r"[-+ ]?[0-9_]+", fullmatch=True))
    @example("9" * 5000)
    def test_parse_any_int(self, value):
        result = parse_non_negative_int(value)

        if result is not None:
            self.assertGreaterEqual(result, 0)
            self.assertEqual(str(result), value.lstrip("0") or "0")

    @given(
        st.dictionaries(
            st.from_regex(r"[!-+\--~]+", fullmatch=True),
            st.text(st.characters(exclude_categories=["Cs"])),
        )
    )
    def test_metadata_round_trip(self, metadata):
        header = ",".join(
            f"{key} {encode_base64(value.encode())}" for key, value in metadata.items()
        )

        self.assertEqual(parse_upload_metadata(header), metadata)

    @given(st.text() | st.from_regex(r"[a-z]+ [A-Za-z0-9+/=!]*", fullmatch=True))
    def test_parse_any_metadata(self, header):
        with contextlib.suppress(ValueError):
            parse_upload_metadata(header)

    @given(
        st.text(
            st.sampled_from("ABab01+/="),
        ),
        st.sampled_from("!-_ \n\u00e9"),
        st.data(),
    )
    def test_metadata_with_invalid_character(self, value, character, data):
        index = data.draw(st.integers(0, len(value)))

        with self.assertRaises(ValueError):
            parse_upload_metadata(f"key {value[:index]}{character}{value[index:]}")

    @given(st.sampled_from(tus_checksum_algorithms), st.binary(), st.binary())
    def test_checksum(self, algorithm, chunk, other_chunk):
        checksum = encode_checksum(algorithm, chunk)

        self.assertTrue(checksum_matches(checksum, chunk))
        self.assertEqual(checksum_matches(checksum, other_chunk), chunk == other_chunk)

    @given(
        st.text()
        | st.tuples(st.sampled_from(tus_checksum_algorithms), st.text()).map(" ".join),
        st.binary(),
    )
    @example("md5 \u00e9", b"")
    def test_parse_any_checksum(self, checksum, chunk):
        with contextlib.suppress(InvalidChecksumHeader):
            checksum_matches(checksum, chunk)


class S3RequestTests(SimpleTestCase):
    def parse(self, parse_request, body):
        request = RequestFactory().post("/", data=body, content_type="application/json")

        with contextlib.suppress(InvalidRequest):
            return parse_request(request)

    @given(
        st.binary()
        | (
            json_values
            | json_objects_with("contentType", "filename", "fileSize", "s3UploadDir")
        )
        .map(json.dumps)
        .map(str.encode)
    )
    @example(b"[" * 100_000)
    def test_parse_any_create_upload_request(self, body):
        result = self.parse(parse_create_upload_request, body)

        if result is not None:
            self.assertIsInstance(result["contentType"], str)
            self.assertIsInstance(result["filename"], str)
            self.assertNotEqual(result["filename"], "")
            self.assertGreaterEqual(result["fileSize"] or 0, 0)

    @given(
        st.binary()
        | st.fixed_dictionaries(
            {"parts": json_values | st.lists(json_objects_with("ETag", "PartNumber"))}
        )
        .map(json.dumps)
        .map(str.encode)
    )
    @example(b"[" * 100_000)
    def test_parse_any_complete_upload_request(self, body):
        result = self.parse(parse_complete_upload_request, body)

        if result is not None:
            self.assertNotEqual(result["parts"], [])


class UploadsTests(SimpleTestCase):
    @given(raw_json)
    @example("{")
    @example("[1]")
    @example("[{}]")
    @example('[{"type": "placeholder"}]')
    @example("[" * 100_000)
    def test_parse_any_uploads(self, raw_data):
        form_data = FormData({"f-uploads": raw_data, "f-metadata": raw_data}, "f")

        # These never raise an exception
        uploads = form_data.s3_and_placeholder_uploads
        has_existing_uploads = form_data.has_existing_uploads

        try:
            parse_uploads(raw_data)
        except ValueError:
            self.assertEqual(uploads, [])
            self.assertFalse(has_existing_uploads)

    @given(
        st.lists(st.tuples(st.text(), st.text(min_size=1), st.integers(min_value=0)))
    )
    def test_placeholder_round_trip(self, values):
        initial_data = [
            PlaceholderUploadedFile(
                name=name, file_id=file_id, size=size
            ).get_initial_data()
            for name, file_id, size in values
        ]

        form_data = FormData({"f-uploads": json.dumps(initial_data)}, "f")

        result = []
        for upload in form_data.s3_and_placeholder_uploads:
            assert isinstance(upload, PlaceholderUploadedFile)
            result.append(upload.get_initial_data())

        self.assertEqual(result, initial_data)


class TusUploadMachine(RuleBasedStateMachine):
    """
    Send random requests to the tus views, and compare the result with a simple model:
    the size and the received data of each upload.
    """

    uploads = Bundle("uploads")

    def __init__(self):
        super().__init__()
        self.client = Client()
        self.sizes = {}
        self.data = {}
        self.names = {}
        self.deleted = set()

    def teardown(self):
        TemporaryUploadedFile.objects.all().delete()
        remove_test_files()
        cache.clear()

    def is_active(self, upload):
        return (
            upload not in self.deleted and len(self.data[upload]) < self.sizes[upload]
        )

    def patch(self, upload, chunk, offset, **extra):
        return self.client.patch(
            f"/upload/{upload}",
            data=chunk,
            # Not content_type, because the client ignores that for an empty chunk
            CONTENT_TYPE="application/offset+octet-stream",
            HTTP_TUS_RESUMABLE="1.0.0",
            HTTP_UPLOAD_OFFSET=str(offset),
            **extra,
        )

    def create_upload(self, size, name):
        response = self.client.post(
            "/upload/",
            HTTP_TUS_RESUMABLE="1.0.0",
            HTTP_UPLOAD_LENGTH=str(size),
            HTTP_UPLOAD_METADATA=(
                f"formId {encode_base64(b'form1')},"
                f"filename {encode_base64(name.encode())}"
            ),
        )
        assert response.status_code == 201

        upload = response["ResourceId"]
        self.sizes[upload] = size
        self.data[upload] = b""
        self.names[upload] = name
        return upload

    # Start with an upload, so the other rules can always run
    @initialize(target=uploads, size=st.integers(1, 20), name=names)
    def create_first(self, size, name):
        return self.create_upload(size, name)

    @rule(target=uploads, size=st.integers(0, 20), name=names)
    def create(self, size, name):
        return self.create_upload(size, name)

    @rule(
        upload=uploads,
        chunk=st.binary(max_size=15),
        algorithm=st.none() | st.sampled_from(tus_checksum_algorithms),
    )
    def patch_at_offset(self, upload, chunk, algorithm):
        extra = (
            {"HTTP_UPLOAD_CHECKSUM": encode_checksum(algorithm, chunk)}
            if algorithm
            else {}
        )
        new_data = self.data[upload] + chunk
        is_active = self.is_active(upload)

        response = self.patch(upload, chunk, len(self.data[upload]), **extra)

        if not is_active:
            assert response.status_code == 410
        elif len(new_data) > self.sizes[upload]:
            assert response.status_code == 413
        else:
            assert response.status_code == 204
            assert response["Upload-Offset"] == str(len(new_data))
            self.data[upload] = new_data

    @rule(upload=uploads)
    def patch_rest(self, upload):
        """Finish the upload; random chunks don't often have the right size"""
        if self.is_active(upload):
            rest = b"x" * (self.sizes[upload] - len(self.data[upload]))
            response = self.patch(upload, rest, len(self.data[upload]))

            assert response.status_code == 204
            self.data[upload] += rest

    @rule(upload=uploads, chunk=st.binary(max_size=15), offset=st.integers(0, 30))
    def patch_at_wrong_offset(self, upload, chunk, offset):
        if offset == len(self.data[upload]):
            offset += 1

        response = self.patch(upload, chunk, offset)

        assert response.status_code == (409 if self.is_active(upload) else 410)

    @rule(
        upload=uploads,
        chunk=st.binary(max_size=15),
        algorithm=st.sampled_from(tus_checksum_algorithms),
    )
    def patch_with_wrong_checksum(self, upload, chunk, algorithm):
        response = self.patch(
            upload,
            chunk,
            len(self.data[upload]),
            HTTP_UPLOAD_CHECKSUM=encode_checksum(algorithm, chunk + b"x"),
        )

        assert response.status_code == 460

    @rule(upload=uploads)
    def delete(self, upload):
        response = self.client.delete(f"/upload/{upload}", HTTP_TUS_RESUMABLE="1.0.0")

        assert response.status_code == 204
        self.deleted.add(upload)

    @invariant()
    def head_returns_offset(self):
        for upload, data in self.data.items():
            response = self.client.head(f"/upload/{upload}", HTTP_TUS_RESUMABLE="1.0.0")

            if self.is_active(upload):
                assert response.status_code == 200
                assert response["Upload-Offset"] == str(len(data))
                assert response["Upload-Length"] == str(self.sizes[upload])
            else:
                assert response.status_code == 404

    @invariant()
    def files_have_received_data(self):
        for upload, data in self.data.items():
            path = get_upload_path().joinpath(upload)

            if upload in self.deleted:
                assert not path.exists()
            else:
                assert path.read_bytes() == data

    @invariant()
    def finished_uploads_have_record(self):
        records = TemporaryUploadedFile.objects.values_list(
            "file_id", "original_filename", "form_id"
        )

        assert sorted(records) == sorted(
            (upload, self.names[upload], "form1")
            for upload in self.data
            if upload not in self.deleted and not self.is_active(upload)
        )

    @invariant()
    def cache_has_only_active_uploads(self):
        for upload in self.data:
            cached = cache.get_many(
                [f"tus-uploads/{upload}/{key}" for key in [*CACHE_KEYS, "lock"]]
            )

            assert len(cached) == (len(CACHE_KEYS) if self.is_active(upload) else 0)


class TusUploadTests(TestCase):
    def test_random_requests(self):
        run_state_machine_as_test(
            TusUploadMachine,
            settings=settings(
                deadline=None, max_examples=get_max_examples(50), stateful_step_count=20
            ),
        )
