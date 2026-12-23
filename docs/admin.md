## Django admin

Use `FileFormAdmin` instead of `ModelAdmin` to support django-file-form uploads.

```python
from django_file_form.model_admin import FileFormAdmin


class ExampleAdmin(FileFormAdmin):
    pass


admin.site.register(Example, ExampleAdmin)
```

- The temporary files are deleted after `save_related`, so the `save_m2m` method of your form can still use the uploaded files.
- Also see the `testproject` directory in the repository.
- Inline forms are not supported.
