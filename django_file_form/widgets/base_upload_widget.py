import json
from typing import Any

from django.forms import ClearableFileInput
from django.template.defaultfilters import filesizeformat
from django.utils.translation import gettext_lazy as _

from django_file_form.conf import get_max_upload_size

TRANSLATIONS = {
    "Cancel": _("Cancel"),
    "Delete": _("Delete"),
    "Delete failed": _("Delete failed"),
    "Upload failed": _("Upload failed"),
    "Drop your files here": _("Drop your files here"),
    "Invalid file type": _("Invalid file type. Try again"),
    "File is too large": _("File is too large. The maximum size is {size}."),
    "Upload progress for {filename}": _("Upload progress for {filename}"),
    "{filename} uploaded": _("{filename} uploaded"),
    "{filename} removed": _("{filename} removed"),
    "Upload failed: {filename}": _("Upload failed: {filename}"),
    "Delete failed: {filename}": _("Delete failed: {filename}"),
}


def get_translations() -> dict[str, str]:
    """The translations for the JavaScript code, in the current language"""
    translations = {key: str(text) for key, text in TRANSLATIONS.items()}
    max_size = get_max_upload_size()

    # Format the size here, so that it's the same as in the error of the form field.
    # If {size} is still there, the JavaScript code fills it in; for example, if the
    # maximum is set after the page is opened.
    if max_size is not None:
        translations["File is too large"] = translations["File is too large"].format(
            size=filesizeformat(max_size)
        )

    return translations


class BaseUploadWidget(ClearableFileInput):
    template_name = "django_file_form/upload_widget.html"

    def get_context(
        self, name: str, value: Any, attrs: dict[str, Any] | None
    ) -> dict[str, Any]:
        context = super().get_context(name, value, attrs)

        context["translations"] = json.dumps(get_translations())

        return context
