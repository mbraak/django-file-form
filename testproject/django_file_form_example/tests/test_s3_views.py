import json
import os
from unittest import mock

from botocore.exceptions import ClientError
from django.contrib.auth.models import User
from django.test import Client, SimpleTestCase, TestCase, override_settings

from django_file_form.s3_multipart import utils
from django_file_form.s3_multipart.utils import get_safe_content_type, get_storage
from django_file_form.uploaded_file import S3UploadedFileWithId
from django_file_form.widgets.form_data import FormData
from django_file_form_example.tests.utils.mock_s3 import BUCKET_NAME, MockS3Mixin


class S3ViewTests(MockS3Mixin, TestCase):
    def test_create_upload(self):
        response = self.create_upload(filename="test.txt", s3_upload_dir="dir1")

        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertRegex(data["key"], r"^temp_uploads/dir1/[a-zA-Z0-9]{22}/test\.txt$")

        uploads = self.s3.list_multipart_uploads(Bucket=BUCKET_NAME)["Uploads"]
        self.assertEqual(
            [(upload["Key"], upload["UploadId"]) for upload in uploads],
            [(data["key"], data["uploadId"])],
        )

    def test_create_upload_without_upload_dir(self):
        response = self.create_upload(filename="test.txt", s3_upload_dir="")

        self.assertRegex(
            response.json()["key"], r"^temp_uploads/[a-zA-Z0-9]{22}/test\.txt$"
        )

    @override_settings(FILE_FORM_UPLOAD_DIR="other_uploads")
    def test_create_upload_with_custom_upload_dir(self):
        response = self.create_upload(filename="test.txt", s3_upload_dir="dir1")

        self.assertRegex(
            response.json()["key"], r"^other_uploads/dir1/[a-zA-Z0-9]{22}/test\.txt$"
        )

    def test_uploads_with_the_same_name(self):
        """An upload can't overwrite the file of another upload that started later"""
        upload1 = self.create_upload(filename="test.txt", s3_upload_dir="dir1").json()
        upload2 = self.create_upload(filename="test.txt", s3_upload_dir="dir1").json()

        self.upload_and_complete(upload2, b"second")
        self.upload_and_complete(upload1, b"first")

        for upload, content in [(upload1, b"first"), (upload2, b"second")]:
            body = self.s3.get_object(Bucket=BUCKET_NAME, Key=upload["key"])["Body"]
            self.assertEqual(body.read(), content)

    def test_create_upload_sets_content_type(self):
        data = self.create_upload(
            filename="test.txt", s3_upload_dir="dir1", content_type="text/plain"
        ).json()

        self.upload_and_complete(data, b"abc")

        head = self.s3.head_object(Bucket=BUCKET_NAME, Key=data["key"])
        self.assertEqual(head["ContentType"], "text/plain")

    def test_create_upload_replaces_unsafe_content_type(self):
        data = self.create_upload(
            filename="test.html", s3_upload_dir="dir1", content_type="text/html"
        ).json()

        self.upload_and_complete(data, b"<script></script>")

        head = self.s3.head_object(Bucket=BUCKET_NAME, Key=data["key"])
        self.assertEqual(head["ContentType"], "application/octet-stream")

    def test_sign_upload_part(self):
        data = self.create_upload(filename="test.txt", s3_upload_dir="dir1").json()

        response = Client().get(f"/s3upload/{data['uploadId']}/1", {"key": data["key"]})

        self.assertEqual(response.status_code, 200)
        url = response.json()["url"]
        self.assertIn(f"{BUCKET_NAME}", url)
        self.assertIn(data["key"], url)
        self.assertIn(f"uploadId={data['uploadId']}", url)
        self.assertIn("partNumber=1", url)
        self.assertIn("Signature", url)

    def test_complete_upload(self):
        data = self.create_upload(filename="test.txt", s3_upload_dir="dir1").json()

        response = self.upload_and_complete(data, b"abcdef")

        self.assertEqual(response.status_code, 200)
        self.assertIn(data["key"], response.json()["location"])

        body = self.s3.get_object(Bucket=BUCKET_NAME, Key=data["key"])["Body"]
        self.assertEqual(body.read(), b"abcdef")
        self.assertNotIn("Uploads", self.s3.list_multipart_uploads(Bucket=BUCKET_NAME))

    def test_form_accepts_completed_upload(self):
        data = self.create_upload(filename="test.txt", s3_upload_dir="dir1").json()
        completed = self.upload_and_complete(data, b"abcdef").json()
        upload = {
            "type": "s3",
            "id": data["uploadId"],
            "name": data["key"],
            "original_name": "test.txt",
            "signature": completed["signature"],
            "size": 6,
        }

        [file] = FormData(
            {"file-uploads": json.dumps([upload])}, "file"
        ).s3_and_placeholder_uploads

        assert isinstance(file, S3UploadedFileWithId)
        self.assertEqual(file.read(), b"abcdef")
        # The file can be used as initial data for another form
        self.assertEqual(file.get_initial_data(), upload)

    def test_abort_upload(self):
        data = self.create_upload(filename="test.txt", s3_upload_dir="dir1").json()

        response = Client().delete(f"/s3upload/{data['uploadId']}/?key={data['key']}")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {})
        self.assertNotIn("Uploads", self.s3.list_multipart_uploads(Bucket=BUCKET_NAME))

    def test_create_upload_with_null_upload_dir(self):
        response = self.create_upload(filename="test.txt", s3_upload_dir=None)

        self.assertRegex(
            response.json()["key"], r"^temp_uploads/[a-zA-Z0-9]{22}/test\.txt$"
        )

    def test_create_upload_with_invalid_request(self):
        valid = {"filename": "test.txt", "s3UploadDir": "dir1", "contentType": ""}

        for body, status in [
            ("abc", "Invalid json"),
            ("[]", "Expected a json object"),
            (json.dumps({**valid, "filename": ""}), "Missing or invalid filename"),
            (json.dumps({**valid, "filename": 1}), "Missing or invalid filename"),
            (json.dumps({**valid, "s3UploadDir": 1}), "Missing or invalid s3UploadDir"),
            (
                json.dumps({"filename": "test.txt", "s3UploadDir": "dir1"}),
                "Missing or invalid contentType",
            ),
            (json.dumps({**valid, "fileSize": "1"}), "Invalid fileSize"),
            (json.dumps({**valid, "fileSize": 1.5}), "Invalid fileSize"),
            (json.dumps({**valid, "fileSize": True}), "Invalid fileSize"),
            (json.dumps({**valid, "fileSize": -1}), "Invalid fileSize"),
        ]:
            with self.subTest(body=body):
                response = Client().post(
                    "/s3upload/", data=body, content_type="application/json"
                )

                self.assertEqual(response.status_code, 400)
                self.assertEqual(response.json(), {"status": status})

        self.assertNotIn("Uploads", self.s3.list_multipart_uploads(Bucket=BUCKET_NAME))

    @override_settings(FILE_FORM_MAX_UPLOAD_SIZE=5)
    def test_create_upload_that_is_too_large(self):
        response = self.create_upload("test.txt", "dir1", fileSize=6)

        self.assertEqual(response.status_code, 413)
        self.assertEqual(response.json(), {"status": "File is too large", "maxSize": 5})
        self.assertNotIn("Uploads", self.s3.list_multipart_uploads(Bucket=BUCKET_NAME))

        response = self.create_upload("test.txt", "dir1", fileSize=5)
        self.assertEqual(response.status_code, 200)

    @override_settings(FILE_FORM_MAX_UPLOAD_SIZE=5)
    def test_complete_upload_that_is_too_large(self):
        """The browser can send a wrong size, or no size"""
        for extra in [{"fileSize": 1}, {}]:
            with self.subTest(extra=extra):
                data = self.create_upload("test.txt", "dir1", **extra).json()

                response = self.upload_and_complete(data, b"abcdef")

                self.assertEqual(response.status_code, 413)
                self.assertEqual(
                    response.json(), {"status": "File is too large", "maxSize": 5}
                )
                # The file is deleted
                self.assertNotIn(
                    "Contents", self.s3.list_objects_v2(Bucket=BUCKET_NAME)
                )

    @override_settings(FILE_FORM_MAX_UPLOAD_SIZE=5)
    def test_complete_upload_with_maximum_size(self):
        data = self.create_upload("test.txt", "dir1", fileSize=5).json()

        response = self.upload_and_complete(data, b"abcde")

        self.assertEqual(response.status_code, 200)
        self.assertIn("signature", response.json())

    def test_complete_upload_with_invalid_request(self):
        data = self.create_upload(filename="test.txt", s3_upload_dir="dir1").json()
        url = f"/s3upload/{data['uploadId']}/complete?key={data['key']}"

        for body, status in [
            ("abc", "Invalid json"),
            ("{}", "Missing or invalid parts"),
            (json.dumps({"parts": []}), "Missing or invalid parts"),
            (json.dumps({"parts": ["abc"]}), "Missing or invalid parts"),
            (json.dumps({"parts": [{"PartNumber": 1}]}), "Missing or invalid parts"),
            (
                json.dumps({"parts": [{"ETag": "abc", "PartNumber": "1"}]}),
                "Missing or invalid parts",
            ),
            (
                json.dumps({"parts": [{"ETag": "abc", "PartNumber": True}]}),
                "Missing or invalid parts",
            ),
        ]:
            with self.subTest(body=body):
                response = Client().post(
                    url, data=body, content_type="application/json"
                )

                self.assertEqual(response.status_code, 400)
                self.assertEqual(response.json(), {"status": status})

    def test_abort_unknown_upload(self):
        response = Client().delete("/s3upload/unknown/?key=temp_uploads/test.txt")

        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.json(), {"status": "Upload not found"})

    def test_complete_unknown_upload(self):
        # moto doesn't raise NoSuchUpload when completing an unknown upload, but S3 does
        with mock.patch(
            "django_file_form.s3_multipart.views.get_storage"
        ) as get_storage:
            client = get_storage.return_value.connection.meta.client
            client.complete_multipart_upload.side_effect = ClientError(
                {"Error": {"Code": "NoSuchUpload"}}, "CompleteMultipartUpload"
            )

            response = Client().post(
                "/s3upload/unknown/complete?key=temp_uploads/test.txt",
                data=json.dumps({"parts": [{"ETag": "abc", "PartNumber": 1}]}),
                content_type="application/json",
            )

        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.json(), {"status": "Upload not found"})

    def test_other_s3_errors_are_raised(self):
        with mock.patch(
            "django_file_form.s3_multipart.views.get_storage"
        ) as get_storage:
            client = get_storage.return_value.connection.meta.client
            client.abort_multipart_upload.side_effect = ClientError(
                {"Error": {"Code": "AccessDenied"}}, "AbortMultipartUpload"
            )

            with self.assertRaises(ClientError):
                Client().delete("/s3upload/upload1/?key=temp_uploads/test.txt")

    def test_requests_without_key(self):
        data = self.create_upload(filename="test.txt", s3_upload_dir="dir1").json()
        upload_id = data["uploadId"]
        client = Client()

        responses = [
            client.get(f"/s3upload/{upload_id}/1"),
            client.delete(f"/s3upload/{upload_id}/"),
            client.post(
                f"/s3upload/{upload_id}/complete",
                data=json.dumps({"parts": [{"ETag": "abc", "PartNumber": 1}]}),
                content_type="application/json",
            ),
        ]

        for response in responses:
            self.assertEqual(response.status_code, 400)
            self.assertEqual(response.json(), {"status": "Missing or invalid key"})

        # The upload isn't aborted or completed
        uploads = self.s3.list_multipart_uploads(Bucket=BUCKET_NAME)["Uploads"]
        self.assertEqual([upload["UploadId"] for upload in uploads], [upload_id])

    @override_settings(FILE_FORM_MUST_LOGIN=True)
    def test_must_login(self):
        client = Client()

        self.s3.create_multipart_upload(Bucket=BUCKET_NAME, Key="temp_uploads/a.txt")
        [upload] = self.s3.list_multipart_uploads(Bucket=BUCKET_NAME)["Uploads"]
        upload_id = upload["UploadId"]

        responses = [
            self.create_upload(filename="b.txt", s3_upload_dir="", client=client),
            client.get(f"/s3upload/{upload_id}/1", {"key": "temp_uploads/a.txt"}),
            client.post(
                f"/s3upload/{upload_id}/complete?key=temp_uploads/a.txt",
                data=json.dumps({"parts": []}),
                content_type="application/json",
            ),
            client.delete(f"/s3upload/{upload_id}/?key=temp_uploads/a.txt"),
        ]

        for response in responses:
            self.assertEqual(response.status_code, 403)
            self.assertEqual(response.json(), {"status": "permission denied"})

        # Nothing was created, completed or aborted
        self.assertEqual(
            [
                (upload["Key"], upload["UploadId"])
                for upload in self.s3.list_multipart_uploads(Bucket=BUCKET_NAME)[
                    "Uploads"
                ]
            ],
            [("temp_uploads/a.txt", upload_id)],
        )

    @override_settings(FILE_FORM_MUST_LOGIN=True)
    def test_upload_when_logged_in(self):
        client = Client()
        client.force_login(User.objects.create_user("user1"))

        response = self.create_upload(
            filename="test.txt", s3_upload_dir="dir1", client=client
        )
        self.assertEqual(response.status_code, 200)
        data = response.json()

        response = client.get(f"/s3upload/{data['uploadId']}/1", {"key": data["key"]})
        self.assertEqual(response.status_code, 200)

        response = client.delete(f"/s3upload/{data['uploadId']}/?key={data['key']}")
        self.assertEqual(response.status_code, 200)

    @override_settings(FILE_FORM_MUST_LOGIN=True)
    def test_must_login_does_not_change_unsupported_method(self):
        self.assertEqual(Client().get("/s3upload/").status_code, 405)

    def test_unsupported_methods(self):
        client = Client()

        self.assertEqual(client.get("/s3upload/").status_code, 405)
        self.assertEqual(client.post("/s3upload/upload1/").status_code, 405)
        self.assertEqual(client.post("/s3upload/upload1/1").status_code, 405)
        self.assertEqual(client.get("/s3upload/upload1/complete").status_code, 405)

    def create_upload(
        self,
        filename,
        s3_upload_dir,
        content_type="text/plain",
        client=None,
        **extra,
    ):
        return (client or Client()).post(
            "/s3upload/",
            data=json.dumps(
                {
                    "filename": filename,
                    "s3UploadDir": s3_upload_dir,
                    "contentType": content_type,
                    **extra,
                }
            ),
            content_type="application/json",
        )

    def upload_and_complete(self, data, body):
        part = self.s3.upload_part(
            Bucket=BUCKET_NAME,
            Key=data["key"],
            UploadId=data["uploadId"],
            PartNumber=1,
            Body=body,
        )

        return Client().post(
            f"/s3upload/{data['uploadId']}/complete?key={data['key']}",
            data=json.dumps({"parts": [{"ETag": part["ETag"], "PartNumber": 1}]}),
            content_type="application/json",
        )


class SafeContentTypeTests(SimpleTestCase):
    def test_safe(self):
        docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"

        for content_type, expected in [
            ("text/plain", "text/plain"),
            ("text/csv", "text/csv"),
            ("image/png", "image/png"),
            ("application/pdf", "application/pdf"),
            ("application/epub+zip", "application/epub+zip"),
            (docx, docx),
            (" Image/JPEG ", "image/jpeg"),
            ("audio/webm;codecs=opus", "audio/webm"),
        ]:
            with self.subTest(content_type=content_type):
                self.assertEqual(get_safe_content_type(content_type), expected)

    def test_unsafe(self):
        for content_type in [
            # Can have scripts
            "text/html",
            "TEXT/HTML",
            " text/html ; charset=utf-8",
            "application/xhtml+xml",
            "image/svg+xml",
            "text/xml",
            "application/xml",
            "text/xsl",
            "text/javascript",
            "application/x-javascript",
            "application/ecmascript",
            "text/javascript1.5",
            "text/jscript",
            "text/livescript",
            "multipart/x-mixed-replace",
            # A browser guesses the type
            "",
            "text",
            "/",
            "image/",
            "/png",
            "image/png/",
            "image/text/html",
            "*/*",
            "unknown/unknown",
            "application/unknown",
            "image/png,text/html",
            "image/png, text/html",
            "text /html",
            "text/html\n",
            "image/png\r\nX-Header: 1",
            "text/h\u00e9",
        ]:
            with self.subTest(content_type=content_type):
                self.assertEqual(
                    get_safe_content_type(content_type), "application/octet-stream"
                )


class LookupEnvTests(SimpleTestCase):
    # Use names that don't exist in a real environment
    def lookup(self, environ):
        with mock.patch.dict(os.environ, environ):
            return utils.lookup_env(["DFF_TEST_FIRST", "DFF_TEST_SECOND"])

    def test_first_name(self):
        self.assertEqual(self.lookup({"DFF_TEST_FIRST": "first"}), "first")

    def test_second_name(self):
        self.assertEqual(self.lookup({"DFF_TEST_SECOND": "second"}), "second")

    def test_first_name_takes_precedence(self):
        self.assertEqual(
            self.lookup({"DFF_TEST_FIRST": "first", "DFF_TEST_SECOND": "second"}),
            "first",
        )

    def test_empty_value_is_skipped(self):
        self.assertEqual(
            self.lookup({"DFF_TEST_FIRST": "", "DFF_TEST_SECOND": "second"}),
            "second",
        )

    def test_not_found(self):
        self.assertIsNone(self.lookup({}))
        self.assertIsNone(self.lookup({"DFF_TEST_FIRST": ""}))


class S3SettingsTests(SimpleTestCase):
    @override_settings(
        AWS_STORAGE_BUCKET_NAME="",
        AWS_S3_ACCESS_KEY_ID="",
        AWS_ACCESS_KEY_ID="",
        AWS_S3_SECRET_ACCESS_KEY="",
        AWS_SECRET_ACCESS_KEY="",
        AWS_S3_ENDPOINT_URL="",
    )
    def test_settings_from_environment(self):
        environ = {
            "DJANGO_AWS_STORAGE_BUCKET_NAME": "env-bucket",
            "AWS_S3_ENDPOINT_URL": "http://env-s3-endpoint",
            "AWS_ENDPOINT_URL": "http://env-endpoint",
        }

        with mock.patch.dict(os.environ, environ):
            storage = get_storage()

        self.assertEqual(storage.bucket_name, "env-bucket")
        self.assertEqual(storage.endpoint_url, "http://env-s3-endpoint")

    @override_settings(AWS_S3_ENDPOINT_URL="")
    def test_endpoint_from_generic_environment_variable(self):
        with mock.patch.dict(os.environ, {"AWS_ENDPOINT_URL": "http://env-endpoint"}):
            os.environ.pop("AWS_S3_ENDPOINT_URL", None)
            storage = get_storage()

        self.assertEqual(storage.endpoint_url, "http://env-endpoint")

    @override_settings(
        AWS_STORAGE_BUCKET_NAME="settings-bucket",
        AWS_S3_ACCESS_KEY_ID="settings-s3-access",
        AWS_ACCESS_KEY_ID="settings-access",
        AWS_S3_SECRET_ACCESS_KEY="settings-s3-secret",
        AWS_SECRET_ACCESS_KEY="settings-secret",
        AWS_S3_ENDPOINT_URL="http://settings-endpoint",
    )
    def test_settings_take_precedence(self):
        environ = {
            "DJANGO_AWS_STORAGE_BUCKET_NAME": "env-bucket",
            "AWS_S3_ACCESS_KEY_ID": "env-s3-access",
            "AWS_ACCESS_KEY_ID": "env-access",
            "AWS_S3_SECRET_ACCESS_KEY": "env-s3-secret",
            "AWS_SECRET_ACCESS_KEY": "env-secret",
            "AWS_S3_ENDPOINT_URL": "http://env-s3-endpoint",
            "AWS_ENDPOINT_URL": "http://env-endpoint",
        }

        with mock.patch.dict(os.environ, environ):
            storage = get_storage()

        self.assertEqual(storage.bucket_name, "settings-bucket")
        self.assertEqual(storage.access_key, "settings-s3-access")
        self.assertEqual(storage.secret_key, "settings-s3-secret")
        self.assertEqual(storage.endpoint_url, "http://settings-endpoint")

    @override_settings(
        AWS_S3_ADDRESSING_STYLE="path",
        AWS_S3_REGION_NAME="eu-west-1",
        AWS_S3_SIGNATURE_VERSION="s3v4",
    )
    def test_client_uses_storage_settings(self):
        client = get_storage().connection.meta.client

        self.assertEqual(client.meta.region_name, "eu-west-1")
        self.assertEqual(client.meta.config.signature_version, "s3v4")
        self.assertEqual(client.meta.config.s3, {"addressing_style": "path"})
