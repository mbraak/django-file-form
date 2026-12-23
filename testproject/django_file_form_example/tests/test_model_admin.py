import json
from unittest import mock

from django.contrib import admin
from django.contrib.admin.models import LogEntry
from django.contrib.auth.models import User
from django.core.files.base import ContentFile
from django.forms import ModelForm
from django.test import TestCase, override_settings

from django_file_form.forms import (
    FileFormMixin,
    MultipleUploadedFileField,
    UploadedFileField,
)
from django_file_form.models import TemporaryUploadedFile
from django_file_form_example.models import Example, Example2, ExampleFile
from django_file_form_example.tests.utils.test_utils import (
    get_random_id,
    read_file,
    remove_test_files,
)

# The manifest storage needs collectstatic, which unit tests shouldn't depend on
STORAGES = {
    "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
    "staticfiles": {"BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"},
}


class RelatedFilesForm(FileFormMixin, ModelForm):
    """Saves the attachments as objects of another model"""

    attachments = MultipleUploadedFileField(required=False)

    class Meta:
        model = Example
        fields = ["title", "input_file"]
        field_classes = {"input_file": UploadedFileField}

    def _save_m2m(self):
        super()._save_m2m()  # type: ignore[misc]

        example2 = Example2.objects.create(title=self.instance.title)
        for file in self.cleaned_data["attachments"] or []:
            ExampleFile.objects.create(example=example2, input_file=file)


def create_temporary_file(form_id, field_name, filename, content):
    return TemporaryUploadedFile.objects.create(
        file_id=get_random_id(),
        form_id=form_id,
        field_name=field_name,
        original_filename=filename,
        uploaded_file=ContentFile(content, get_random_id()),
    )


@override_settings(STORAGES=STORAGES)
class ModelAdminTests(TestCase):
    def setUp(self):
        super().setUp()

        self.client.force_login(
            User.objects.create_superuser("admin", "admin@example.com", "password")
        )

    def tearDown(self) -> None:
        try:
            remove_test_files()
        finally:
            super().tearDown()

    @override_settings(DJANGO_FILE_FORM_COVERAGE_JS=False)
    def test_media(self):
        media = admin.site.get_model_admin(Example).media

        # Media has no public accessors for its files
        self.assertIn("file_form/file_form.min.js", media._js)  # type: ignore[attr-defined]
        self.assertIn("file_form/auto_init.js", media._js)  # type: ignore[attr-defined]
        self.assertEqual(media._css["all"], ["file_form/file_form.css"])  # type: ignore[attr-defined]

    def test_add_page(self):
        response = self.client.get("/admin/django_file_form_example/example/add/")

        self.assertEqual(response.status_code, 200)
        self.assertContains(response, "file_form/file_form.css")
        self.assertContains(response, "file_form/auto_init.js")
        self.assertContains(response, 'name="form_id"')
        self.assertContains(response, 'name="input_file-uploads"')

    def test_save_model_deletes_temporary_files(self):
        form_id = get_random_id()
        temporary_uploaded_file = TemporaryUploadedFile.objects.create(
            file_id=get_random_id(),
            form_id=form_id,
            field_name="input_file",
            original_filename="test.txt",
            uploaded_file=ContentFile(b"abc", "test.txt"),
        )
        temporary_file_name = str(temporary_uploaded_file.uploaded_file)

        response = self.client.post(
            "/admin/django_file_form_example/example/add/",
            {"title": "example1", "form_id": form_id, "input_file-uploads": "[]"},
        )

        self.assertEqual(response.status_code, 302)

        example = Example.objects.get(title="example1")
        self.assertEqual(example.input_file.name, "example/test.txt")
        self.assertEqual(example.input_file.read(), b"abc")
        example.input_file.close()

        self.assertFalse(TemporaryUploadedFile.objects.exists())
        self.assertFalse(
            temporary_uploaded_file.uploaded_file.storage.exists(temporary_file_name)
        )

    def test_save_related_files(self):
        form_id = get_random_id()
        create_temporary_file(form_id, "input_file", "main.txt", b"main")
        create_temporary_file(form_id, "attachments", "one.txt", b"one")
        create_temporary_file(form_id, "attachments", "two.txt", b"two")
        model_admin = admin.site.get_model_admin(Example)

        with mock.patch.object(model_admin, "form", RelatedFilesForm):
            response = self.client.post(
                "/admin/django_file_form_example/example/add/",
                {"title": "example1", "form_id": form_id},
            )

        self.assertEqual(response.status_code, 302)
        self.assertEqual(read_file(Example.objects.get().input_file), b"main")
        self.assertEqual(
            [read_file(f.input_file) for f in ExampleFile.objects.all()],
            [b"one", b"two"],
        )
        self.assertFalse(TemporaryUploadedFile.objects.exists())

    def test_list_editable(self):
        example = Example.objects.create(title="old")
        model_admin = admin.site.get_model_admin(Example)

        with (
            mock.patch.object(model_admin, "list_display", ["id", "title"]),
            mock.patch.object(model_admin, "list_editable", ["title"]),
        ):
            response = self.client.post(
                "/admin/django_file_form_example/example/",
                {
                    "form-TOTAL_FORMS": "1",
                    "form-INITIAL_FORMS": "1",
                    "form-0-id": str(example.pk),
                    "form-0-title": "new",
                    "_save": "Save",
                },
            )

        self.assertEqual(response.status_code, 302)
        example.refresh_from_db()
        self.assertEqual(example.title, "new")

    def change_example(self, example, data, upload=None):
        """Post the change form like the browser does; returns the changed fields"""
        url = f"/admin/django_file_form_example/example/{example.pk}/change/"
        form = self.client.get(url).context["adminform"].form
        post_data = {
            name: form[name].value()
            for name in form.fields
            if name != "input_file" and form[name].value() is not None
        }
        post_data.update(data)

        if upload:
            create_temporary_file(post_data["form_id"], "input_file", *upload)

        response = self.client.post(url, post_data)
        self.assertEqual(response.status_code, 302)

        message = json.loads(LogEntry.objects.latest("pk").change_message)
        return message[0]["changed"]["fields"] if message else []

    def test_history(self):
        example = Example.objects.create(title="example1")
        example.input_file.save("test.txt", ContentFile(b"abc"))
        # Django keeps the files that are replaced or cleared
        storage = example.input_file.storage
        self.addCleanup(storage.delete, "example/test.txt")
        self.addCleanup(storage.delete, "example/other.txt")

        self.assertEqual(self.change_example(example, {}), [])
        self.assertEqual(self.change_example(example, {"title": "new"}), ["Title"])
        self.assertEqual(
            self.change_example(example, {}, upload=("other.txt", b"def")),
            ["Input file"],
        )
        self.assertEqual(
            self.change_example(example, {"input_file-metadata": '{"a": 1}'}),
            ["Input file"],
        )
        self.assertEqual(
            self.change_example(example, {"title": "x", "input_file-uploads": "[]"}),
            ["Title", "Input file"],
        )

        example.refresh_from_db()
        self.assertFalse(example.input_file)
        # Still without a file
        self.assertEqual(self.change_example(example, {}), [])

    def test_history_with_multiple_files(self):
        example = Example.objects.create(title="example1")
        model_admin = admin.site.get_model_admin(Example)

        with mock.patch.object(model_admin, "form", RelatedFilesForm):
            self.assertEqual(self.change_example(example, {}), [])
