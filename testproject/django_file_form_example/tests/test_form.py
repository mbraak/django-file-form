import json
from typing import Any
from unittest import mock

from django.core.exceptions import ValidationError
from django.core.files.base import ContentFile
from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.signing import Signer
from django.forms import CharField, Form
from django.forms.widgets import FILE_INPUT_CONTRADICTION
from django.test import TestCase, override_settings
from django.utils.datastructures import MultiValueDict
from django.utils.translation import override

from django_file_form.fields import MultipleUploadedFileField, UploadedFileField
from django_file_form.forms import FileFormMixin
from django_file_form.models import TemporaryUploadedFile
from django_file_form.signature import sign_placeholder
from django_file_form.uploaded_file import PlaceholderUploadedFile, UploadedTusFile
from django_file_form.widgets import UploadWidget
from django_file_form_example.models import Example, Example2, ExampleFile
from django_file_form_example.tests.utils.mock_s3 import (
    BUCKET_NAME,
    MockS3Mixin,
    sign_content,
)
from django_file_form_example.tests.utils.test_utils import (
    get_random_id,
    read_file,
    remove_test_files,
)


class TestForm(FileFormMixin, Form):
    main_notebook = UploadedFileField(required=False)
    attachments = MultipleUploadedFileField(required=False)


class FormTests(TestCase):
    def test_empty_form(self):
        form = TestForm(
            data={
                "main_notebook": None,
                "attachments": [],
            }
        )

        self.assertTrue(form.is_valid())

    def test_upload_notebook(self):
        uploaded_tus_file = UploadedTusFile(
            file=ContentFile("xyz", "test.txt"), file_id="111"
        )
        files = {"main_notebook": uploaded_tus_file}

        form = TestForm(data={}, files=files)

        self.assertTrue(form.is_valid())
        self.assertEqual(form.cleaned_data["main_notebook"].name, "test.txt")

    def test_upload_attachments(self):
        uploaded_tus_file1 = UploadedTusFile(
            file=ContentFile("abc", "test1.txt"), file_id="112"
        )
        uploaded_tus_file2 = UploadedTusFile(
            file=ContentFile("def", "test2.txt"), file_id="113"
        )
        files = {"attachments": [uploaded_tus_file1, uploaded_tus_file2]}

        form = TestForm(data={}, files=files)

        self.assertTrue(form.is_valid())

        self.assertSetEqual(
            {file.name for file in form.cleaned_data["attachments"]},
            {"test2.txt", "test1.txt"},
        )

    def test_placeholder(self):
        placeholder_uploaded_file = PlaceholderUploadedFile(
            name="placeholder1.txt", size=100
        )
        initial = {"attachments": [placeholder_uploaded_file]}

        form = TestForm(data={}, files={}, initial=initial)

        self.assertTrue(form.is_valid())
        self.assertEqual(
            [file.name for file in form.cleaned_data["attachments"]],
            ["placeholder1.txt"],
        )


class MaxFilesTests(TestCase):
    message = "Too many files. The maximum number of files is 2."

    def setUp(self):
        super().setUp()

        self.existing = [
            ExampleFile(input_file=f"example/{i}.txt").input_file for i in range(3)
        ]
        self.placeholders = [
            PlaceholderUploadedFile(f"{i}.txt", size=1) for i in range(3)
        ]
        self.new = [SimpleUploadedFile(f"new{i}.txt", b"abc") for i in range(3)]

    def assert_too_many_files(self, field, data, initial=None):
        with self.assertRaises(ValidationError) as cm:
            field.clean(data, initial)

        self.assertEqual(cm.exception.messages, [self.message])
        self.assertEqual(cm.exception.code, "too_many_files")

    def test_new_files(self):
        field = MultipleUploadedFileField(max_files=2)

        self.assertEqual(field.clean(self.new[:2]), self.new[:2])
        self.assert_too_many_files(field, self.new)

    def test_counts_existing_files_and_placeholders(self):
        field = MultipleUploadedFileField(max_files=2)

        self.assertEqual(len(field.clean(self.new[:1], self.existing[:1])), 2)
        self.assert_too_many_files(field, self.new[:1], self.existing[:2])
        self.assert_too_many_files(field, self.placeholders[:2] + self.new[:1])

    def test_too_many_existing_files(self):
        """The form can be saved if the user doesn't add files"""
        field = MultipleUploadedFileField(max_files=2)

        self.assertEqual(field.clean([], self.existing), self.existing)
        self.assertEqual(field.clean(self.placeholders), self.placeholders)

    def test_without_maximum(self):
        self.assertEqual(MultipleUploadedFileField().clean(self.new), self.new)

    def test_no_files(self):
        field = MultipleUploadedFileField(max_files=2)

        with self.assertRaisesMessage(ValidationError, "This field is required."):
            field.clean([])

    def test_custom_message(self):
        field = MultipleUploadedFileField(
            max_files=2, error_messages={"too_many_files": "Max {max}!"}
        )

        with self.assertRaisesMessage(ValidationError, "Max 2!"):
            field.clean(self.new)

    def test_translations(self):
        field = MultipleUploadedFileField(max_files=2)

        for language in ["de", "es", "fi", "fr", "nl"]:
            with (
                self.subTest(language=language),
                override(language),
                self.assertRaises(ValidationError) as cm,
            ):
                field.clean(self.new)

            [message] = cm.exception.messages
            self.assertIn("2", message)
            self.assertNotEqual(message, self.message)

    def test_form_with_tus_uploads(self):
        class MaxFilesForm(FileFormMixin, Form):
            attachments = MultipleUploadedFileField(max_files=2)

        self.addCleanup(remove_test_files)

        for i in range(3):
            create_temporary_uploaded_file("form1", "attachments", f"{i}.txt", b"abc")

        form = MaxFilesForm(data={"form_id": "form1"})
        self.assertEqual(form.errors, {"attachments": [self.message]})

        # The user removes a file and submits the form again
        TemporaryUploadedFile.objects.all()[0].delete()

        form = MaxFilesForm(data={"form_id": "form1"})
        self.assertTrue(form.is_valid())


class S3TestForm(TestForm):
    s3_upload_dir = "s3_dir"


def create_temporary_uploaded_file(form_id, field_name, filename, content):
    return TemporaryUploadedFile.objects.create(
        file_id=get_random_id(),
        form_id=form_id,
        field_name=field_name,
        original_filename=filename,
        uploaded_file=ContentFile(content, get_random_id()),
    )


def existing_uploads(*names):
    return json.dumps([{"type": "existing", "name": name, "size": 3} for name in names])


class GetRemovedFilesTests(TestCase):
    def setUp(self):
        super().setUp()

        self.example = Example2.objects.create(title="abc")
        self.one, self.two = (self.add_file(name) for name in ["one.txt", "two.txt"])

    def tearDown(self) -> None:
        try:
            remove_test_files()
        finally:
            super().tearDown()

    def add_file(self, name):
        example_file = ExampleFile(example=self.example)
        example_file.input_file.save(name, ContentFile(b"abc"))
        self.addCleanup(
            example_file.input_file.storage.delete, str(example_file.input_file)
        )
        return example_file

    def get_files(self):
        return [f.input_file for f in self.example.files.order_by("pk")]

    def submit(self, page, keep, form_class=TestForm, **data):
        """Submit the form that was rendered as `page`; the initial files are current"""
        form = form_class(
            data={
                "attachments-shown": page["attachments-shown"].value(),
                "attachments-uploads": existing_uploads(
                    *[f.input_file.name for f in keep]
                ),
                **data,
            },
            initial={"attachments": self.get_files()},
        )
        self.assertTrue(form.is_valid())
        return form

    def open_page(self):
        return TestForm(initial={"attachments": self.get_files()})

    def get_removed(self, form):
        return [f.instance for f in form.get_removed_files("attachments")]

    def test_removed_file(self):
        form = self.submit(self.open_page(), keep=[self.one])

        self.assertEqual(self.get_removed(form), [self.two])

    def test_no_changes(self):
        form = self.submit(self.open_page(), keep=[self.one, self.two])

        self.assertEqual(self.get_removed(form), [])

    def test_removed_all_files(self):
        form = self.submit(self.open_page(), keep=[])

        self.assertEqual(self.get_removed(form), [self.one, self.two])

    def test_changes_after_the_page_was_opened(self):
        page = self.open_page()
        self.one.delete()
        self.add_file("three.txt")

        # The user removes the second file, and doesn't know about the third file
        form = self.submit(page, keep=[self.one])

        self.assertEqual(self.get_removed(form), [self.two])

    def test_page_rendered_again_after_a_validation_error(self):
        page = self.submit(self.open_page(), keep=[self.one])
        self.add_file("three.txt")

        form = self.submit(page, keep=[self.one])

        self.assertEqual(self.get_removed(form), [self.two])

    def test_without_valid_shown_input(self):
        for shown in ["", "{invalid", "null", "1", '{"a": 1}', '["other.txt", 1, {}]']:
            with self.subTest(shown=shown):
                form = self.submit(
                    self.open_page(), keep=[], **{"attachments-shown": shown}
                )

                self.assertEqual(self.get_removed(form), [])

    def test_file_missing_from_storage(self):
        self.one.input_file.storage.delete(self.one.input_file.name)

        form = self.submit(self.open_page(), keep=[])

        self.assertEqual(self.get_removed(form), [self.two])

    def test_kept_file_missing_from_storage(self):
        page = self.open_page()
        self.one.input_file.storage.delete(self.one.input_file.name)

        form = self.submit(page, keep=[self.one])

        self.assertEqual(
            [f.instance for f in form.cleaned_data["attachments"]], [self.one]
        )
        self.assertEqual(self.get_removed(form), [self.two])

    def test_kept_empty_file(self):
        self.one.input_file.save("empty.txt", ContentFile(b""))
        self.addCleanup(self.one.input_file.storage.delete, str(self.one.input_file))

        form = self.submit(self.open_page(), keep=[self.one])

        self.assertEqual(
            [f.instance for f in form.cleaned_data["attachments"]], [self.one]
        )

    def test_new_files_and_placeholders(self):
        form_id = get_random_id()
        create_temporary_uploaded_file(form_id, "attachments", "new.txt", b"new")
        files = [*self.get_files(), PlaceholderUploadedFile("x.txt", size=1)]
        page = TestForm(initial={"attachments": files})

        form = TestForm(
            data={
                "form_id": form_id,
                "attachments-shown": page["attachments-shown"].value(),
                "attachments-uploads": "[]",
            },
            initial={"attachments": files},
        )

        self.assertEqual(self.get_removed(form), [self.one, self.two])
        self.assertEqual(
            [f.name for f in form.cleaned_data["attachments"]], ["new.txt"]
        )

    def test_form_prefix(self):
        form = TestForm(
            data={
                "abc-attachments-shown": json.dumps([self.one.input_file.name]),
                "abc-attachments-uploads": "[]",
            },
            initial={"attachments": self.get_files()},
            prefix="abc",
        )

        self.assertEqual(self.get_removed(form), [self.one])

    def test_disabled_field(self):
        class DisabledForm(TestForm):
            attachments = MultipleUploadedFileField(disabled=True, required=False)

        form = self.submit(self.open_page(), keep=[], form_class=DisabledForm)

        self.assertEqual(self.get_removed(form), [])

    def test_invalid_form(self):
        class RequiredForm(TestForm):
            title = CharField()

        form = RequiredForm(
            data={
                "attachments-shown": self.open_page()["attachments-shown"].value(),
                "attachments-uploads": "[]",
            },
            initial={"attachments": self.get_files()},
        )

        self.assertEqual(self.get_removed(form), [])

    def test_single_file(self):
        form_id = get_random_id()
        create_temporary_uploaded_file(form_id, "main_notebook", "new.txt", b"new")
        existing = existing_uploads(self.one.input_file.name)

        for description, data, removed in [
            ("kept", {"main_notebook-uploads": existing}, []),
            ("removed", {"main_notebook-uploads": "[]"}, [self.one]),
            (
                "replaced",
                {"main_notebook-uploads": "[]", "form_id": form_id},
                [self.one],
            ),
            (
                "replaced without JavaScript",
                {"main_notebook-uploads": existing, "form_id": form_id},
                [self.one],
            ),
        ]:
            with self.subTest(description):
                form = TestForm(
                    data=data, initial={"main_notebook": self.one.input_file}
                )

                self.assertEqual(
                    [f.instance for f in form.get_removed_files("main_notebook")],
                    removed,
                )

    def test_without_initial_files(self):
        form = TestForm(data={})

        self.assertEqual(form.get_removed_files("main_notebook"), [])
        self.assertEqual(form.get_removed_files("attachments"), [])


class FileFormMixinTests(TestCase):
    def tearDown(self) -> None:
        try:
            remove_test_files()
        finally:
            super().tearDown()

    def test_hidden_fields(self):
        form = TestForm()

        self.assertEqual(form.fields["upload_url"].initial, "/upload/")
        self.assertNotIn("s3_upload_dir", form.fields)
        self.assertTrue(form.fields["form_id"].initial)
        self.assertEqual(form.fields["main_notebook-uploads"].initial, "[]")
        self.assertEqual(form.fields["attachments-uploads"].initial, "[]")
        self.assertEqual(form.fields["attachments-shown"].initial, "[]")
        self.assertNotIn("main_notebook-shown", form.fields)

    def test_s3_upload_dir_on_class(self):
        form = S3TestForm()

        self.assertEqual(form.fields["upload_url"].initial, "/s3upload/")
        self.assertEqual(form.fields["s3_upload_dir"].initial, "s3_dir")

    def test_s3_upload_dir_argument(self):
        form = S3TestForm(s3_upload_dir="other_dir")

        self.assertEqual(form.fields["upload_url"].initial, "/s3upload/")
        self.assertEqual(form.fields["s3_upload_dir"].initial, "other_dir")

    def test_temporary_uploads(self):
        form_id = get_random_id()
        create_temporary_uploaded_file(form_id, "main_notebook", "notebook.txt", b"abc")
        create_temporary_uploaded_file(form_id, "attachments", "a1.txt", b"def")
        create_temporary_uploaded_file(form_id, "attachments", "a2.txt", b"ghi")
        # Other forms and fields are ignored
        create_temporary_uploaded_file(get_random_id(), "attachments", "x.txt", b"x")
        create_temporary_uploaded_file(form_id, "other_field", "y.txt", b"y")

        form = TestForm(data={"form_id": form_id})

        self.assertTrue(form.is_valid())
        notebook = form.cleaned_data["main_notebook"]
        self.assertIsInstance(notebook, UploadedTusFile)
        self.assertEqual(notebook.name, "notebook.txt")
        self.assertEqual(read_file(notebook), b"abc")
        self.assertCountEqual(
            [(f.name, read_file(f)) for f in form.cleaned_data["attachments"]],
            [("a1.txt", b"def"), ("a2.txt", b"ghi")],
        )

    def test_temporary_uploads_with_latest_file_for_single_field(self):
        form_id = get_random_id()
        create_temporary_uploaded_file(form_id, "main_notebook", "first.txt", b"abc")
        create_temporary_uploaded_file(form_id, "main_notebook", "second.txt", b"def")

        form = TestForm(data={"form_id": form_id})

        self.assertTrue(form.is_valid())
        self.assertEqual(form.cleaned_data["main_notebook"].name, "second.txt")

    def test_temporary_uploads_with_files_dict(self):
        # django-formtools passes a dict instead of a MultiValueDict
        form_id = get_random_id()
        create_temporary_uploaded_file(form_id, "main_notebook", "notebook.txt", b"abc")
        create_temporary_uploaded_file(form_id, "attachments", "a1.txt", b"def")
        create_temporary_uploaded_file(form_id, "attachments", "a2.txt", b"ghi")

        files: dict[str, Any] = {}
        form = TestForm(data={"form_id": form_id}, files=files)

        self.assertIsInstance(files["attachments"], list)
        self.assertTrue(form.is_valid())
        self.assertEqual(form.cleaned_data["main_notebook"].name, "notebook.txt")
        self.assertCountEqual(
            [f.name for f in form.cleaned_data["attachments"]], ["a1.txt", "a2.txt"]
        )

    def test_temporary_uploads_with_files_multi_value_dict(self):
        form_id = get_random_id()
        create_temporary_uploaded_file(form_id, "attachments", "a1.txt", b"def")
        create_temporary_uploaded_file(form_id, "attachments", "a2.txt", b"ghi")

        files: MultiValueDict[str, Any] = MultiValueDict()
        TestForm(data={"form_id": form_id}, files=files)

        self.assertCountEqual(
            [f.name for f in files.getlist("attachments")], ["a1.txt", "a2.txt"]
        )

    def test_without_temporary_uploads(self):
        form = TestForm(data={"form_id": get_random_id()})

        self.assertEqual(dict(form.files), {})
        self.assertTrue(form.is_valid())
        # Without upload data the single file widget returns False ("no file")
        self.assertIs(form.cleaned_data["main_notebook"], False)
        self.assertIsNone(form.cleaned_data["attachments"])

    def test_temporary_uploads_with_prefix(self):
        form_id = get_random_id()
        create_temporary_uploaded_file(
            form_id, "form1-main_notebook", "notebook.txt", b"abc"
        )

        form = TestForm(data={"form1-form_id": form_id}, prefix="form1")

        self.assertTrue(form.is_valid())
        self.assertEqual(form.cleaned_data["main_notebook"].name, "notebook.txt")

    def test_delete_temporary_files(self):
        form_id = get_random_id()
        create_temporary_uploaded_file(form_id, "main_notebook", "notebook.txt", b"abc")
        create_temporary_uploaded_file(form_id, "attachments", "a1.txt", b"def")
        other = create_temporary_uploaded_file(
            get_random_id(), "attachments", "x.txt", b"x"
        )

        form = TestForm(data={"form_id": form_id})
        form.delete_temporary_files()

        self.assertEqual(list(TemporaryUploadedFile.objects.all()), [other])

    def test_delete_temporary_files_without_form_id(self):
        temporary_uploaded_file = create_temporary_uploaded_file(
            get_random_id(), "attachments", "a1.txt", b"def"
        )

        TestForm(data={}).delete_temporary_files()

        self.assertEqual(
            list(TemporaryUploadedFile.objects.all()), [temporary_uploaded_file]
        )

    def test_keep_existing_file(self):
        initial_file = PlaceholderUploadedFile(name="existing.txt", size=3)

        form = TestForm(
            data={"main_notebook-uploads": existing_uploads("existing.txt")},
            initial={"main_notebook": initial_file},
        )

        self.assertTrue(form.is_valid())
        self.assertIs(form.cleaned_data["main_notebook"], initial_file)

    def test_remove_existing_file(self):
        form = TestForm(
            data={"main_notebook-uploads": "[]"},
            initial={
                "main_notebook": PlaceholderUploadedFile(name="existing.txt", size=3)
            },
        )

        self.assertTrue(form.is_valid())
        self.assertFalse(form.cleaned_data["main_notebook"])

    def test_keep_some_existing_files(self):
        file1 = PlaceholderUploadedFile(name="existing1.txt", size=3)
        file2 = PlaceholderUploadedFile(name="existing2.txt", size=3)

        form = TestForm(
            data={"attachments-uploads": existing_uploads("existing2.txt")},
            initial={"attachments": [file1, file2]},
        )

        self.assertTrue(form.is_valid())
        self.assertEqual(form.cleaned_data["attachments"], [file2])

    def test_placeholder_upload_for_single_field(self):
        form = TestForm(
            data={
                "main_notebook-uploads": json.dumps(
                    [
                        {
                            "type": "placeholder",
                            "id": "id1",
                            "name": "placeholder1.txt",
                            "signature": sign_placeholder("id1", "placeholder1.txt", 3),
                            "size": 3,
                        }
                    ]
                )
            }
        )

        self.assertTrue(form.is_valid())
        notebook = form.cleaned_data["main_notebook"]
        self.assertIsInstance(notebook, PlaceholderUploadedFile)
        self.assertEqual(notebook.name, "placeholder1.txt")

    def test_upload_data_leaves_out_missing_files(self):
        missing_file = Example.objects.create(
            title="abc", input_file="example/missing.txt"
        ).input_file
        placeholder = PlaceholderUploadedFile(
            name="placeholder1.txt", file_id="id1", size=3
        )
        form = TestForm(initial={"attachments": [missing_file, placeholder]})

        self.assertEqual(
            json.loads(form.fields["attachments-uploads"].initial),
            [
                {
                    "id": "id1",
                    "name": "placeholder1.txt",
                    "signature": sign_placeholder("id1", "placeholder1.txt", 3),
                    "size": 3,
                    "type": "placeholder",
                }
            ],
        )

    def test_upload_data_and_metadata_from_initial(self):
        form = TestForm(
            initial={
                "main_notebook": PlaceholderUploadedFile(
                    name="placeholder1.txt",
                    file_id="id1",
                    size=3,
                    metadata={"description": "abc"},
                )
            }
        )

        self.assertEqual(
            json.loads(form.fields["main_notebook-uploads"].initial),
            [
                {
                    "id": "id1",
                    "name": "placeholder1.txt",
                    "signature": sign_placeholder("id1", "placeholder1.txt", 3),
                    "size": 3,
                    "type": "placeholder",
                }
            ],
        )
        self.assertEqual(
            json.loads(form.fields["main_notebook-metadata"].initial),
            {"placeholder1.txt": {"description": "abc"}},
        )


class FieldTests(TestCase):
    def test_accept(self):
        form = Form()
        form.fields["f"] = UploadedFileField(accept="image/*")
        form.fields["m"] = MultipleUploadedFileField(accept=".pdf")

        self.assertEqual(form.fields["f"].widget.attrs, {"accept": "image/*"})
        self.assertEqual(
            form.fields["m"].widget.attrs, {"accept": ".pdf", "multiple": "multiple"}
        )
        self.assertEqual(UploadedFileField().widget.attrs, {})

    def test_bound_data(self):
        field = UploadedFileField()

        self.assertEqual(field.bound_data("new", "initial"), "new")
        self.assertEqual(field.bound_data(None, "initial"), "initial")
        self.assertEqual(
            field.bound_data(FILE_INPUT_CONTRADICTION, "initial"), "initial"
        )

    def test_multiple_bound_data(self):
        field = MultipleUploadedFileField()

        self.assertEqual(field.bound_data(None, None), [])
        self.assertEqual(field.bound_data(["new"], None), ["new"])
        self.assertEqual(field.bound_data(None, "initial"), ["initial"])
        self.assertEqual(
            field.bound_data(["new1", "new2"], ["initial"]),
            ["initial", "new1", "new2"],
        )

    def test_multiple_to_python(self):
        field = MultipleUploadedFileField()
        file = UploadedTusFile(file=ContentFile("abc", "test.txt"), file_id="1")

        self.assertIsNone(field.to_python(None))
        self.assertIsNone(field.to_python([]))
        self.assertEqual(field.to_python([file]), [file])
        self.assertEqual(field.to_python(file), [file])


@override_settings(FILE_FORM_MAX_UPLOAD_SIZE=3)
class MaxUploadSizeTests(TestCase):
    message = "File is too large. The maximum size is 3\xa0bytes."

    def test_file_without_javascript(self):
        for size, errors in [
            (3, {}),
            (4, {"main_notebook": [f"test.txt: {self.message}"]}),
        ]:
            with self.subTest(size=size):
                file = SimpleUploadedFile("test.txt", b"a" * size)
                form = TestForm(data={}, files={"main_notebook": file})

                self.assertEqual(form.errors, errors)

    def test_multiple_files_without_javascript(self):
        files = [
            SimpleUploadedFile("small.txt", b"abc"),
            SimpleUploadedFile("large.txt", b"abcd"),
        ]
        form = TestForm(data={}, files=MultiValueDict({"attachments": files}))

        self.assertEqual(form.errors, {"attachments": [f"large.txt: {self.message}"]})

    @override_settings(FILE_FORM_MAX_UPLOAD_SIZE=None)
    def test_no_maximum(self):
        file = SimpleUploadedFile("test.txt", b"abcd")
        form = TestForm(data={}, files={"main_notebook": file})

        self.assertTrue(form.is_valid())

    def test_placeholder_is_not_checked(self):
        placeholder = PlaceholderUploadedFile(name="placeholder1.txt", size=100)
        form = TestForm(data={}, files={}, initial={"attachments": [placeholder]})

        self.assertTrue(form.is_valid())

    def test_custom_message(self):
        field = UploadedFileField(error_messages={"file_too_large": "Max {size}!"})

        with self.assertRaises(ValidationError) as cm:
            field.clean(SimpleUploadedFile("test.txt", b"abcd"))

        self.assertEqual(cm.exception.messages, ["test.txt: Max 3\xa0bytes!"])
        self.assertEqual(cm.exception.code, "file_too_large")

    def test_translated_message(self):
        # cspell:ignore Bestand groot maximale grootte
        with (
            override("nl"),
            self.assertRaisesMessage(ValidationError, "Bestand is te groot."),
        ):
            UploadedFileField().clean(SimpleUploadedFile("test.txt", b"abcd"))

    def get_widget_message(self):
        context = UploadWidget().get_context("file", None, {})
        return json.loads(context["translations"])["File is too large"]

    def test_widget_has_the_same_message(self):
        self.assertEqual(self.get_widget_message(), self.message)

    @override_settings(FILE_FORM_MAX_UPLOAD_SIZE=1536 * 1024)
    def test_widget_has_the_same_translated_message(self):
        with override("nl"):
            message = self.get_widget_message()

            with self.assertRaises(ValidationError) as cm:
                UploadedFileField().clean(
                    SimpleUploadedFile("test.txt", b"a" * (1536 * 1024 + 1))
                )

        self.assertEqual(
            message, "Bestand is te groot. De maximale grootte is 1,5\xa0MB."
        )
        self.assertEqual(cm.exception.messages, [f"test.txt: {message}"])

    @override_settings(FILE_FORM_MAX_UPLOAD_SIZE=None)
    def test_widget_without_maximum(self):
        self.assertIn("{size}", self.get_widget_message())


def s3_upload(filename):
    key = f"temp_uploads/dir1/{filename}"

    return {
        "type": "s3",
        "id": filename,
        "name": key,
        "original_name": filename,
        "signature": sign_content(key, b"abc"),
        "size": 3,
    }


class InvalidUploadsTests(TestCase):
    def test_invalid_uploads(self):
        """The form isn't valid, so the existing files are not removed"""
        existing = {"name": "existing.txt", "size": 1, "type": "existing"}
        initial_file = mock.Mock(spec=PlaceholderUploadedFile)
        initial_file.name = "existing.txt"
        initial_file.metadata = None
        initial_file.get_initial_data.return_value = existing

        for field_name, initial in [
            ("main_notebook", initial_file),
            ("attachments", [initial_file]),
        ]:
            for uploads in ["{", "1", "[1]", "[{}]", '[{"type": "placeholder"}]']:
                with self.subTest(field_name=field_name, uploads=uploads):
                    form = TestForm(
                        data={f"{field_name}-uploads": uploads},
                        initial={field_name: initial},
                    )

                    self.assertFalse(form.is_valid())
                    self.assertTrue(form.has_error(f"{field_name}-uploads", "invalid"))
                    # The page has the existing files when it's rendered again
                    self.assertEqual(
                        json.loads(form[f"{field_name}-uploads"].value()), [existing]
                    )
                    self.assertIn("Enter a valid JSON.", form.as_p())


class PlaceholderTests(TestCase):
    def create_form(self, uploads):
        return TestForm(
            data={"attachments-uploads": json.dumps(uploads)},
            initial={"attachments": self.placeholders},
        )

    def setUp(self):
        super().setUp()

        self.placeholders = [
            # The id can be the primary key of a model
            PlaceholderUploadedFile("a.txt", file_id=1, size=3),
            PlaceholderUploadedFile("b.txt", file_id="id2", size=4),
        ]
        self.uploads = [p.get_initial_data() for p in self.placeholders]

    def test_unchanged_placeholders(self):
        form = self.create_form(self.uploads)

        self.assertTrue(form.is_valid(), form.errors)

    def test_forged_placeholder(self):
        [upload, other] = self.uploads
        without_signature = {k: v for k, v in upload.items() if k != "signature"}

        for forged in [
            {**upload, "name": "/etc/passwd"},
            {**upload, "id": 2},
            {**upload, "size": 1},
            {**upload, "signature": other["signature"]},
            {**upload, "signature": ""},
            {**upload, "signature": None},
            {**upload, "signature": "abc:\ud800"},
            {**upload, "signature": sign_content("a.txt", b"abc")},
            without_signature,
        ]:
            with self.subTest(forged=forged):
                form = self.create_form([forged, other])

                self.assertFalse(form.is_valid())
                self.assertTrue(form.has_error("attachments-uploads", "invalid"))
                # The original files are still there when the form is rendered again
                self.assertEqual(
                    json.loads(form["attachments-uploads"].value()), self.uploads
                )


class MissingS3FileTests(MockS3Mixin, TestCase):
    def setUp(self):
        super().setUp()

        self.s3.put_object(
            Bucket=BUCKET_NAME, Key="temp_uploads/dir1/found.txt", Body=b"abc"
        )

    def create_form(self, **uploads):
        return TestForm(
            data={
                f"{field_name}-uploads": json.dumps(files)
                for field_name, files in uploads.items()
            },
            s3_upload_dir="dir1",
        )

    def test_single_file(self):
        form = self.create_form(main_notebook=[s3_upload("gone.txt")])

        self.assertEqual(
            form.errors,
            {
                "main_notebook": [
                    "gone.txt: File is no longer available. Please upload it again."
                ]
            },
        )
        self.assertTrue(form.has_error("main_notebook", "file_not_found"))
        self.assertEqual(form["main_notebook-uploads"].value(), "[]")
        self.assertNotIn("temp_uploads", form.as_p())

    def test_multiple_files(self):
        existing = {"type": "existing", "name": "example/old.txt", "size": 1}
        found = s3_upload("found.txt")
        form = self.create_form(
            attachments=[existing, s3_upload("a.txt"), found, s3_upload("b.txt")]
        )

        self.assertEqual(
            form.errors["attachments"],
            [
                "a.txt: File is no longer available. Please upload it again.",
                "b.txt: File is no longer available. Please upload it again.",
            ],
        )
        # The other files are still there when the form is rendered again
        self.assertEqual(
            json.loads(form["attachments-uploads"].value()), [existing, found]
        )

    def test_available_file(self):
        form = self.create_form(main_notebook=[s3_upload("found.txt")])

        self.assertTrue(form.is_valid())
        self.assertEqual(form.cleaned_data["main_notebook"].read(), b"abc")
        self.assertEqual(
            json.loads(form["main_notebook-uploads"].value()), [s3_upload("found.txt")]
        )

    def test_invalid_signature(self):
        """A user can't get a file by submitting its key"""
        self.s3.put_object(Bucket=BUCKET_NAME, Key="private/secret.txt", Body=b"abc")
        found = s3_upload("found.txt")
        secret = {**found, "name": "private/secret.txt"}
        without_signature = {k: v for k, v in secret.items() if k != "signature"}

        for upload in [
            # The signature of another file
            secret,
            without_signature,
            {**secret, "signature": ""},
            {**secret, "signature": None},
            {**secret, "signature": ["abc"]},
            {**secret, "signature": "abc:def"},
            {**secret, "signature": "abc:\ud800"},
            {**secret, "signature": Signer().sign_object({"key": secret["name"]})},
        ]:
            with (
                self.subTest(upload=upload),
                mock.patch(
                    "django_file_form.widgets.form_data.S3UploadedFileWithId"
                ) as s3_file,
            ):
                form = self.create_form(main_notebook=[upload])

                self.assertTrue(form.has_error("main_notebook", "file_not_found"))
                self.assertEqual(form["main_notebook-uploads"].value(), "[]")
                # The bucket isn't used
                s3_file.assert_not_called()

    def test_signature_of_previous_file_with_the_same_key(self):
        upload = s3_upload("found.txt")
        self.s3.put_object(Bucket=BUCKET_NAME, Key=upload["name"], Body=b"other user")

        form = self.create_form(main_notebook=[upload])

        self.assertTrue(form.has_error("main_notebook", "file_not_found"))

    def test_changed_data_after_the_file_is_deleted(self):
        """The Django admin uses changed_data after the form is saved"""
        form = self.create_form(main_notebook=[s3_upload("found.txt")])
        self.assertTrue(form.is_valid())

        self.s3.delete_object(Bucket=BUCKET_NAME, Key="temp_uploads/dir1/found.txt")

        self.assertIn("main_notebook", form.changed_data)

    def test_translations(self):
        for language in ["de", "es", "fi", "fr", "nl"]:
            with self.subTest(language=language), override(language):
                form = self.create_form(main_notebook=[s3_upload("gone.txt")])

                [error] = form.errors["main_notebook"]
                self.assertTrue(error.startswith("gone.txt: "))
                self.assertNotIn("File is no longer available", error)
