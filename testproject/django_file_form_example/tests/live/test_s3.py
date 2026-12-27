import threading
from typing import Any

import boto3
from django.test import override_settings
from flask_cors import CORS
from moto.moto_server.werkzeug_app import (
    DomainDispatcherApplication,
    create_backend_app,
)
from selenium.webdriver.common.by import By
from werkzeug.serving import BaseWSGIServer, make_server

from django_file_form_example.models import Example, Example2
from django_file_form_example.tests.utils.base_live_testcase import BaseLiveTestCase
from django_file_form_example.tests.utils.page import Page
from django_file_form_example.tests.utils.test_utils import read_file


def create_backend_app_with_cors(service):
    backend_app = create_backend_app(service)
    CORS(backend_app, expose_headers=["ETag"])
    return backend_app


class S3ServerThread(threading.Thread):
    server: BaseWSGIServer

    def run(self):
        application = DomainDispatcherApplication(create_backend_app_with_cors)
        self.server = make_server(
            "localhost",
            4566,
            application,
        )
        self.server.serve_forever()

    def terminate(self):
        self.server.shutdown()
        self.join()


@override_settings(
    AWS_STORAGE_BUCKET_NAME="bucket1",
    AWS_S3_ENDPOINT_URL="http://localhost:4566",
    AWS_ACCESS_KEY_ID="access1",
    AWS_SECRET_ACCESS_KEY="test1",
    CSP_CONNECT_SRC=("'self'", "http://localhost:4566"),
)
class S3TestCase(BaseLiveTestCase):
    page_class = Page
    page: Page
    # Set in setUpClass; boto3 has no type information
    thread: "S3ServerThread"
    bucket: Any
    s3: Any

    @classmethod
    def setUpClass(cls):
        super().setUpClass()

        thread = S3ServerThread()
        thread.daemon = True
        thread.start()
        cls.thread = thread

        s3 = boto3.resource(
            "s3",
            endpoint_url="http://localhost:4566",
            aws_access_key_id="access1",
            aws_secret_access_key="test1",
            region_name="eu-west-1",
        )
        bucket = s3.Bucket("bucket1")

        bucket.create(
            CreateBucketConfiguration={"LocationConstraint": "eu-west-1"},
        )

        cls.bucket = bucket
        cls.s3 = s3

    def setUp(self):
        super().setUp()

        for file in self.bucket.objects.all():
            self.s3.Object("bucket1", file.key).delete()

    @classmethod
    def tearDownClass(cls):
        try:
            cls.thread.terminate()
        finally:
            super().tearDownClass()

    def test_single_upload(self):
        page = self.page
        page.open("/s3single")

        temp_file = page.create_temp_file("content1")

        page.fill_title_field("abc")
        page.upload_using_js(temp_file)
        page.find_upload_success(temp_file)

        page.submit()
        page.assert_page_contains_text("Upload success")

        example = Example.objects.get(title="abc")
        self.assertEqual(read_file(example.input_file), b"content1")

    def test_empty_file(self):
        page = self.page
        page.open("/s3single")

        temp_file = page.create_temp_file("")

        page.fill_title_field("abc")
        page.upload_using_js(temp_file)
        page.find_upload_success(temp_file)
        page.assert_page_contains_text("0 bytes")

        [file_in_bucket] = self.bucket.objects.all()
        self.assertRegex(
            file_in_bucket.key,
            rf"^temp_uploads/s3_example/\w+/{temp_file.base_name()}$",
        )
        self.assertEqual(file_in_bucket.size, 0)

        # The form field doesn't have allow_empty_file
        page.submit()
        page.assert_page_contains_text("The submitted file is empty.")

    def test_multiple_upload(self):
        page = self.page
        page.open("/s3multiple")

        temp_file = page.create_temp_file("content1")

        page.fill_title_field("abc")
        page.upload_using_js(temp_file)
        page.find_upload_success(temp_file)
        page.assert_page_contains_text("8 bytes")

        files_in_bucket = list(self.bucket.objects.all())
        self.assertEqual(len(files_in_bucket), 1)
        self.assertRegex(
            files_in_bucket[0].key,
            rf"^temp_uploads/s3_example/\w+/{temp_file.base_name()}$",
        )

        page.submit()
        page.assert_page_contains_text("Upload success")

        example2 = Example2.objects.get(title="abc")
        self.assertEqual(example2.files.count(), 1)

        self.assertEqual(
            example2.files.all()[0].input_file.name, f"example/{temp_file.base_name()}"
        )
        self.assertEqual(read_file(example2.files.all()[0].input_file), b"content1")

    def test_submit_error(self):
        page = self.page
        page.open("/s3multiple")

        temp_file = page.create_temp_file("content1")

        page.upload_using_js(temp_file)
        page.find_upload_success(temp_file)
        page.assert_page_contains_text("8 bytes")
        page.submit()

        page.assert_page_contains_text("Title field is required")
        page.find_upload_success(temp_file)
        page.assert_page_contains_text("8 bytes")

        page.fill_title_field("abc")
        page.submit()
        page.assert_page_contains_text("Upload success")

        example2 = Example2.objects.get(title="abc")
        self.assertEqual(example2.files.count(), 1)

        self.assertEqual(
            example2.files.all()[0].input_file.name, f"example/{temp_file.base_name()}"
        )
        self.assertEqual(read_file(example2.files.all()[0].input_file), b"content1")

    @override_settings(FILE_FORM_MAX_UPLOAD_SIZE=10)
    def test_file_too_large(self):
        page = self.page
        page.open("/s3multiple")

        large_file = page.create_temp_file("a" * 11)
        small_file = page.create_temp_file("a" * 10)

        page.upload_using_js(large_file)
        el = page.find_upload_element(extra_class="dff-upload-fail")
        self.assertEqual(
            el.find_element(By.CSS_SELECTOR, ".dff-error").text,
            "File is too large. The maximum size is 10 bytes.",
        )

        page.upload_using_js(small_file)
        page.find_upload_success(small_file, upload_index=1)
        self.assertEqual(len(list(self.bucket.objects.all())), 1)

    def test_missing_file(self):
        page = self.page
        page.open("/s3multiple")

        temp_file = page.create_temp_file("content1")

        page.fill_title_field("abc")
        page.upload_using_js(temp_file)
        page.find_upload_success(temp_file)

        [file_in_bucket] = self.bucket.objects.all()
        file_in_bucket.delete()

        page.submit()
        page.assert_page_contains_text(
            f"{temp_file.base_name()}: File is no longer available. "
            "Please upload it again."
        )
        self.assertEqual(page.get_upload_count(), 0)

        page.upload_using_js(temp_file)
        page.find_upload_success(temp_file)
        page.submit()
        page.assert_page_contains_text("Upload success")

        example2 = Example2.objects.get(title="abc")
        self.assertEqual(read_file(example2.files.get().input_file), b"content1")

    def test_cancel_upload(self):
        page = self.page
        page.open("/s3multiple")

        page.set_slow_network_conditions()

        temp_file = page.create_temp_file(b"a" * (2**21), binary=True)
        page.upload_using_js(temp_file)
        page.wait_until_upload_starts()
        page.cancel_upload()
        page.wait_until_upload_is_removed()

        files_in_bucket = list(self.bucket.objects.all())
        self.assertEqual(len(files_in_bucket), 0)

    def test_upload_with_same_name(self):
        files_in_bucket = list(self.bucket.objects.all())
        self.assertEqual(len(files_in_bucket), 0)

        page = self.page
        page.open("/s3multiple")

        temp_file = page.create_temp_file("content1")

        page.fill_title_field("abc")
        page.upload_using_js(temp_file)
        page.find_upload_success(temp_file)
        page.assert_page_contains_text("8 bytes")

        files_in_bucket = list(self.bucket.objects.all())
        self.assertEqual(len(files_in_bucket), 1)
        self.assertRegex(
            files_in_bucket[0].key,
            rf"^temp_uploads/s3_example/\w+/{temp_file.base_name()}$",
        )

        temp_file.named_temporary_file.write(b"test-test-test")
        temp_file.named_temporary_file.seek(0)

        page.upload_using_js(temp_file)
        page.assert_page_contains_text("14 bytes")

        files_in_bucket = list(self.bucket.objects.all())
        self.assertEqual(len(files_in_bucket), 2)

        page.submit()
        page.assert_page_contains_text("Upload success")

        example2 = Example2.objects.get(title="abc")
        self.assertEqual(example2.files.count(), 1)

        self.assertEqual(
            example2.files.all()[0].input_file.name, f"example/{temp_file.base_name()}"
        )
        self.assertEqual(
            read_file(example2.files.all()[0].input_file), b"test-test-test"
        )

    def test_s3_placeholder(self):
        files_in_bucket = list(self.bucket.objects.all())
        self.assertEqual(len(files_in_bucket), 0)

        page = self.page
        page.open("/s3placeholder")

        file_container = page.selenium.find_element(
            By.CSS_SELECTOR, "#row-example-input_file"
        )
        page.find_upload_success_with_filename(
            "test_placeholder1.txt", container_element=file_container
        )
        page.find_upload_success_with_filename(
            "test_placeholder2.txt", upload_index=1, container_element=file_container
        )

        other_file_container = page.selenium.find_element(
            By.CSS_SELECTOR, "#row-example-other-input_file"
        )
        page.find_upload_success_with_filename(
            "test_placeholder3.txt", container_element=other_file_container
        )

    def test_s3_placeholder_submit(self):
        files_in_bucket = list(self.bucket.objects.all())
        self.assertEqual(len(files_in_bucket), 0)

        page = self.page
        page.open("/s3placeholder")

        file_container = page.selenium.find_element(
            By.CSS_SELECTOR, "#row-example-input_file"
        )

        temp_file = page.create_temp_file("content1")

        page.fill_title_field("abc")
        page.upload_using_js(temp_file)
        page.find_upload_success(
            temp_file, upload_index=2, container_element=file_container
        )
        page.assert_page_contains_text("8 bytes")

        files_in_bucket = list(self.bucket.objects.all())
        self.assertEqual(len(files_in_bucket), 1)
        self.assertRegex(
            files_in_bucket[0].key,
            rf"^temp_uploads/s3_placeholder_example/\w+/{temp_file.base_name()}$",
        )

        page.submit()

        page.assert_page_contains_text("Upload success")
        page.assert_page_contains_text("test_placeholder1.txt")
        page.assert_page_contains_text("test_placeholder2.txt")
        page.assert_page_contains_text("test_placeholder3.txt")
        page.assert_page_contains_text(temp_file.base_name())

    def test_s3_placeholder_submit_error(self):
        files_in_bucket = list(self.bucket.objects.all())
        self.assertEqual(len(files_in_bucket), 0)

        page = self.page
        page.open("/s3placeholder")

        file_container = page.selenium.find_element(
            By.CSS_SELECTOR, "#row-example-input_file"
        )

        temp_file = page.create_temp_file("content1")

        page.upload_using_js(temp_file)
        page.find_upload_success(
            temp_file, upload_index=2, container_element=file_container
        )

        page.submit()

        page.assert_page_contains_text("Title field is required")

        file_container = page.selenium.find_element(
            By.CSS_SELECTOR, "#row-example-input_file"
        )
        page.find_upload_success_with_filename(
            "test_placeholder1.txt", container_element=file_container
        )
        page.find_upload_success_with_filename(
            "test_placeholder2.txt", upload_index=1, container_element=file_container
        )
        page.find_upload_success_with_filename(
            temp_file.base_name(), upload_index=2, container_element=file_container
        )

        other_file_container = page.selenium.find_element(
            By.CSS_SELECTOR, "#row-example-other-input_file"
        )
        page.find_upload_success_with_filename(
            "test_placeholder3.txt", container_element=other_file_container
        )

    def test_s3_placeholder_delete(self):
        files_in_bucket = list(self.bucket.objects.all())
        self.assertEqual(len(files_in_bucket), 0)

        page = self.page
        page.open("/s3placeholder")

        page.delete_ajax_file(field_selector="#row-example-input_file")
        page.wait_until_upload_is_removed(field_selector="#row-example-input_file")

        page.submit()

        page.assert_page_contains_text("Title field is required")

        file_container = page.selenium.find_element(
            By.CSS_SELECTOR, "#row-example-input_file"
        )

        page.find_upload_success_with_filename(
            "test_placeholder2.txt", upload_index=0, container_element=file_container
        )

    def test_model_form_multiple_s3_set(self):
        page = self.page
        page.open("/model_form_multiple_s3_set")

        # form 1
        page.fill_title_field("abc", form_prefix="form-0")

        temp_file1 = page.create_temp_file("123")
        page.upload_js_for_input(
            temp_file1,
            page.selenium.find_element(By.CSS_SELECTOR, "#id_form-0-input_file"),
        )

        page.assert_page_contains_text("3 bytes")

        # form 2
        page.fill_title_field("def", form_prefix="form-1")

        temp_file2 = page.create_temp_file("1234")
        page.upload_js_for_input(
            temp_file2,
            page.selenium.find_element(By.CSS_SELECTOR, "#id_form-1-input_file"),
        )

        page.assert_page_contains_text("4 bytes")

        # submit
        page.submit()
        page.assert_page_contains_text("Upload success")

        # check results
        example1 = Example2.objects.get(title="abc")
        self.assertEqual(example1.files.count(), 1)
        self.assertEqual(read_file(example1.files.all()[0].input_file), b"123")

        example2 = Example2.objects.get(title="def")
        self.assertEqual(example2.files.count(), 1)
        self.assertEqual(read_file(example2.files.all()[0].input_file), b"1234")

    def test_click_handler(self):
        page = self.page
        page.open("/s3single")

        temp_file = page.create_temp_file("content1")

        page.upload_using_js(temp_file)
        page.find_upload_success(temp_file)

        page.selenium.find_element(By.CSS_SELECTOR, ".dff-filename").click()

        filename = temp_file.base_name()
        page.assert_page_contains_text(
            f"Clicked {filename} on field example-input_file"
        )

    def test_click_handler_for_submitted_file(self):
        page = self.page
        page.open("/s3single")

        temp_file = page.create_temp_file("content1")

        page.upload_using_js(temp_file)
        page.find_upload_success(temp_file)

        page.submit()
        page.assert_page_contains_text("Title field is required")

        page.selenium.find_element(By.CSS_SELECTOR, ".dff-filename").click()

        filename = temp_file.base_name()
        page.assert_page_contains_text(
            f"Clicked {filename} on field example-input_file"
        )
