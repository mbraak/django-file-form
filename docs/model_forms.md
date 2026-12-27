## Model forms

You can add a file upload to a `ModelForm` by setting the `field_classes` attribute:

```python
class ExampleModelForm(FileFormMixin, ModelForm):
    class Meta:
        model = Example
        fields = ("title", "input_file")
        field_classes = dict(
            input_file=UploadedFileField,
        )
```

### Removed files

When you edit an object with existing files, the user can remove files. Use `get_removed_files` to
get them. For example, this form saves the files as objects of the `Attachment` model:

```python
class DocumentForm(FileFormMixin, ModelForm):
    attachments = MultipleUploadedFileField(required=False)

    class Meta:
        model = Document
        fields = ("title",)

    def __init__(self, *args, instance=None, **kwargs):
        initial = kwargs.pop("initial", None) or {}

        if instance and instance.pk:
            initial["attachments"] = [a.file for a in instance.attachments.all()]

        super().__init__(*args, instance=instance, initial=initial, **kwargs)

    def _save_m2m(self):
        super()._save_m2m()

        for file in self.get_removed_files("attachments"):
            attachment = file.instance
            file.delete(save=False)
            attachment.delete()

        for file in self.cleaned_data["attachments"] or []:
            if not isinstance(file, FieldFile):
                Attachment.objects.create(document=self.instance, file=file)

        self.delete_temporary_files()
```

- The method returns the `FieldFile` objects from the initial data of the form. It doesn't delete anything.
- Don't delete all files that are missing from `cleaned_data`. Someone else can add a file while the page is open; then it isn't in the submitted data, but the user didn't remove it. `get_removed_files` leaves out such files.
- This uses a hidden `<field>-shown` input. If you render the fields yourself, also render the hidden fields; see [Details](details.md). Without this input, `get_removed_files` returns an empty list for a `MultipleUploadedFileField`.
- For an `UploadedFileField`, it returns the old file if the user removed or replaced it. The last submitted form wins: if someone else adds a file while a page without a file is open, then submitting that page removes the new file.
- Files that are missing from the storage are not on the page, so they are not returned for a `MultipleUploadedFileField`.

### Examples

Also see `ExampleModelForm` and `ExampleMultipleModelForm` in the test project.
