"""
Property based test for the existing, new and removed files of a form; see
https://hypothesis.readthedocs.io
"""

import json
from dataclasses import dataclass, field

from django.core.files.base import ContentFile
from django.db.models.fields.files import FieldFile
from django.forms import CharField, Form
from django.test import TestCase
from hypothesis import settings
from hypothesis import strategies as st
from hypothesis.stateful import (
    Bundle,
    RuleBasedStateMachine,
    consumes,
    initialize,
    invariant,
    precondition,
    rule,
    run_state_machine_as_test,
)

from django_file_form.forms import (
    FileFormMixin,
    MultipleUploadedFileField,
    UploadedFileField,
)
from django_file_form.models import TemporaryUploadedFile
from django_file_form_example.models import Example, Example2, ExampleFile
from django_file_form_example.tests.utils.property_testing import get_max_examples
from django_file_form_example.tests.utils.test_utils import (
    get_random_id,
    read_file,
    remove_test_files,
)

SINGLE = "main_notebook"
MULTIPLE = "attachments"

field_names = st.sampled_from([SINGLE, MULTIPLE])


class DocumentForm(FileFormMixin, Form):
    title = CharField()
    main_notebook = UploadedFileField(required=False)
    attachments = MultipleUploadedFileField(required=False)


@dataclass(eq=False)
class Page:
    """A form that is open in a browser, with the values of the hidden inputs"""

    # Names of the existing attachments that are on the page
    shown: list[str]
    inputs: dict[str, str]
    # The new files for each field: file ID and content
    new: dict[str, dict[str, bytes]] = field(
        default_factory=lambda: {SINGLE: {}, MULTIPLE: {}}
    )

    def get_uploads(self, field_name):
        return json.loads(self.inputs[f"{field_name}-uploads"])

    def set_uploads(self, field_name, uploads):
        self.inputs[f"{field_name}-uploads"] = json.dumps(uploads)

    def existing_names(self, field_name):
        return [
            upload["name"]
            for upload in self.get_uploads(field_name)
            if upload["type"] == "existing"
        ]


class FormMachine(RuleBasedStateMachine):
    """
    Several users edit the files of the same object: they open the page, add and remove
    files, and submit the form. The files are saved like in docs/model_forms.md.

    The model is the content of each saved file by name.
    """

    pages = Bundle("pages")

    def __init__(self):
        super().__init__()
        self.single: dict[str, bytes] = {}
        self.multiple: dict[str, bytes] = {}
        self.missing: set[str] = set()
        self.open_pages: list[Page] = []
        self.file_count = 0
        self.prefix: str | None = None

    def teardown(self):
        remove_test_files()
        TemporaryUploadedFile.objects.all().delete()
        Example.objects.all().delete()
        Example2.objects.all().delete()

    # Helpers

    def get_filename(self):
        """
        Each file has another name. Files are identified by their name in the storage,
        so a new file with the name of a deleted file is the same file for the form.
        """
        self.file_count += 1
        return f"file{self.file_count}.txt"

    def create_form(self, data=None):
        example = Example.objects.get()

        return DocumentForm(
            data=data,
            initial={
                SINGLE: example.input_file or None,
                MULTIPLE: [f.input_file for f in ExampleFile.objects.order_by("pk")],
            },
            prefix=self.prefix,
        )

    def get_inputs(self, form):
        """The values of the hidden inputs, when the form is rendered"""
        return {
            bound_field.name: str(bound_field.value())
            for bound_field in form
            if bound_field.is_hidden
        }

    def post(self, page, title):
        prefix = f"{self.prefix}-" if self.prefix else ""
        inputs = {**page.inputs, "title": title}

        return self.create_form(
            data={f"{prefix}{name}": value for name, value in inputs.items()}
        )

    def save(self, form):
        example = Example.objects.get()

        for file in form.get_removed_files(SINGLE):
            file.delete(save=False)
            example.input_file = None

        new_file = form.cleaned_data[SINGLE]
        if new_file and not isinstance(new_file, FieldFile):
            example.input_file = new_file
        example.save()

        for file in form.get_removed_files(MULTIPLE):
            example_file = file.instance
            file.delete(save=False)
            example_file.delete()

        for file in form.cleaned_data[MULTIPLE] or []:
            if not isinstance(file, FieldFile):
                ExampleFile.objects.create(
                    example=Example2.objects.get(), input_file=file
                )

        form.delete_temporary_files()

    # Rules

    @initialize(
        target=pages,
        prefix=st.sampled_from([None, "abc"]),
        single=st.none() | st.binary(),
        multiple=st.lists(st.binary(), max_size=3),
    )
    def create_object(self, prefix, single, multiple):
        self.prefix = prefix
        example = Example.objects.create(title="abc")
        example2 = Example2.objects.create(title="abc")

        if single is not None:
            example.input_file.save(self.get_filename(), ContentFile(single))
            self.single = {str(example.input_file): single}

        for content in multiple:
            example_file = ExampleFile(example=example2)
            example_file.input_file.save(self.get_filename(), ContentFile(content))
            self.multiple[str(example_file.input_file)] = content

        return self.open_page()

    @rule(target=pages)
    def open_page(self):
        page = Page(
            inputs=self.get_inputs(self.create_form()),
            shown=[name for name in self.multiple if name not in self.missing],
        )
        self.open_pages.append(page)

        assert page.existing_names(MULTIPLE) == page.shown
        assert page.existing_names(SINGLE) == [
            name for name in self.single if name not in self.missing
        ]
        return page

    @rule(page=pages, field_name=field_names, content=st.binary(min_size=1))
    def add_file(self, page, field_name, content):
        filename = self.get_filename()
        file_id = get_random_id()

        TemporaryUploadedFile.objects.create(
            file_id=file_id,
            form_id=page.inputs["form_id"],
            field_name=f"{self.prefix}-{field_name}" if self.prefix else field_name,
            original_filename=filename,
            uploaded_file=ContentFile(content, file_id),
        )

        # A new file replaces the file of a single field
        uploads = [] if field_name == SINGLE else page.get_uploads(field_name)
        if field_name == SINGLE:
            page.new[SINGLE] = {}

        page.new[field_name][file_id] = content
        page.set_uploads(
            field_name,
            [
                *uploads,
                {
                    "id": file_id,
                    "name": filename,
                    "size": len(content),
                    "type": "tus",
                    "url": "",
                },
            ],
        )

    @rule(page=pages, field_name=field_names, data=st.data())
    def remove_file(self, page, field_name, data):
        uploads = page.get_uploads(field_name)
        if not uploads:
            return

        upload = uploads.pop(data.draw(st.integers(0, len(uploads) - 1)))
        page.set_uploads(field_name, uploads)

        if upload["type"] == "tus":
            # A single field can also have older files, that the new file replaced
            if field_name == SINGLE:
                TemporaryUploadedFile.objects.filter(
                    form_id=page.inputs["form_id"], field_name__endswith=SINGLE
                ).delete()
            else:
                TemporaryUploadedFile.objects.get(file_id=upload["id"]).delete()

            del page.new[field_name][upload["id"]]

    @precondition(lambda self: self.multiple)
    @rule(data=st.data())
    def delete_from_storage(self, data):
        """The file is missing, but the object still has it"""
        name = data.draw(st.sampled_from(sorted(self.multiple)))
        ExampleFile.fs.delete(name)
        self.missing.add(name)

    @rule(page=pages)
    def submit_invalid(self, page):
        """The form is rendered again, and the user can go on"""
        form = self.post(page, title="")

        assert not form.is_valid()
        assert form.get_removed_files(SINGLE) == []
        assert form.get_removed_files(MULTIPLE) == []

        inputs = self.get_inputs(form)
        assert inputs == page.inputs
        page.inputs = inputs

    @rule(page=consumes(pages))
    def submit(self, page):
        form = self.post(page, title="abc")
        assert form.is_valid(), form.errors

        self.check_single(page, form)
        self.check_multiple(page, form)

        self.save(form)
        self.open_pages.remove(page)
        self.update_saved_files(page)

    # Checks

    def check_single(self, page, form):
        """The last submitted form wins, also if the file wasn't on the page"""
        file = form.cleaned_data[SINGLE]
        removed = [f.name for f in form.get_removed_files(SINGLE)]
        is_kept = bool(page.existing_names(SINGLE))

        if page.new[SINGLE]:
            assert [file.file_id] == list(page.new[SINGLE])
        elif is_kept and self.single:
            assert [file.name] == list(self.single)
        else:
            assert not file

        assert removed == ([] if is_kept else list(self.single))

        if not is_kept:
            self.single = {}

    def check_multiple(self, page, form):
        files = form.cleaned_data[MULTIPLE] or []
        removed = [f.name for f in form.get_removed_files(MULTIPLE)]

        # Someone else can delete a file that is on the page, or add one that isn't
        on_page = page.existing_names(MULTIPLE)
        kept = [name for name in self.multiple if name in on_page]

        assert [f.name for f in files if isinstance(f, FieldFile)] == kept
        assert sorted(
            f.file_id for f in files if not isinstance(f, FieldFile)
        ) == sorted(page.new[MULTIPLE])
        assert removed == [
            name for name in self.multiple if name in page.shown and name not in kept
        ]

        for name in removed:
            del self.multiple[name]

    def update_saved_files(self, page):
        """Add the new files to the model; their names are given by the storage"""
        single_name = str(Example.objects.get().input_file)
        if page.new[SINGLE]:
            self.single = {single_name: next(iter(page.new[SINGLE].values()))}

        new_files = {
            str(f.input_file): read_file(f.input_file)
            for f in ExampleFile.objects.order_by("pk")
            if f.input_file.name not in self.multiple
        }
        assert sorted(new_files.values()) == sorted(page.new[MULTIPLE].values())
        self.multiple.update(new_files)

    @invariant()
    def saved_files_match(self):
        example = Example.objects.first()
        if not example:
            return

        single = [example.input_file] if example.input_file else []
        multiple = [f.input_file for f in ExampleFile.objects.order_by("pk")]

        for files, expected in [(single, self.single), (multiple, self.multiple)]:
            assert [f.name for f in files] == list(expected)

            for f in files:
                if f.name in self.missing:
                    assert not f.storage.exists(f.name)
                else:
                    assert read_file(f) == expected[str(f)]

    @invariant()
    def temporary_files_belong_to_open_pages(self):
        form_ids = {page.inputs["form_id"] for page in self.open_pages}
        file_ids = {
            file_id
            for page in self.open_pages
            for new_files in page.new.values()
            for file_id in new_files
        }
        temporary_files = TemporaryUploadedFile.objects.all()

        assert {f.form_id for f in temporary_files} <= form_ids
        assert {f.file_id for f in temporary_files} >= file_ids


class FormPropertyTests(TestCase):
    def test_random_edits(self):
        run_state_machine_as_test(
            FormMachine,
            settings=settings(
                deadline=None,
                max_examples=get_max_examples(100),
                stateful_step_count=20,
            ),
        )
