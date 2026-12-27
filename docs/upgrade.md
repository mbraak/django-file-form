## Upgrade from version 5 (to 6.0)

Version 6.0 has several security fixes; see the [changelog](changelog.md). There are no new migrations.

For all projects:

* Python 3.10 is no longer supported; use Python 3.11 or later.
* Update the JavaScript file together with the Python package, if you serve it yourself or cache it.
    * With an old JavaScript file, forms with S3 uploads or placeholders aren't valid.
    * This also applies to pages that are open during the upgrade. The user must reload the page and upload S3 files again.
* If you use `FILE_FORM_MAX_UPLOAD_SIZE`, the form fields now also check files that are posted without JavaScript.
* The CSS now supports dark mode, if your page sets the `color-scheme` CSS property. If you have custom CSS for this, check if you still need it.

If you use placeholders:

* The server now signs the placeholders. If you create the value of the `<field>-uploads` input yourself, for example in a test, use the `get_initial_data` method of `PlaceholderUploadedFile` to get a placeholder with a signature.

If you upload files to S3:

* The key of an uploaded file now has a random directory; for example, `temp_uploads/dir1/<random>/report.txt`.
    * Use `original_name` if you need the name of the file, instead of removing the directory from `name`.
    * If you save this key in a `FileField`, check that `max_length` is large enough. The key is 23 characters longer.
* The form only accepts files with a signature from the server. If you complete uploads with your own JavaScript or in a test, add the `signature` from the response to the data in the `<field>-uploads` input.
* `FILE_FORM_MAX_UPLOAD_SIZE` now also applies to S3. If you use this setting:
    * Check that the maximum isn't too low for your S3 uploads.
    * Your credentials need the `s3:DeleteObject` permission, to delete files that are too large.
* Files that can contain scripts, such as HTML, SVG and XML, are stored as `application/octet-stream`. Browsers download these files instead of opening them. See [Content type](details.md#content-type).

If you use `FileFormAdmin`:

* The temporary files are now deleted in `save_related` instead of `save_model`. If you override `save_related`, call `super().save_related(...)`.

## Upgrade from version 1.0 (to 2.0)

* Add reference to `file_form/file_form.css`:
    * `<link rel="stylesheet" href="{% static "file_form/file_form.css" %}">`
* Remove `django_file_form.ajaxuploader` from `INSTALLED_APPS` in your settings
* Remove reference to `ajaxuploader/js/fileuploader.js` in your template
* Remove reference to `ajaxuploader/css/fileuploader.css` in your template
* You don't have to include jQuery; the fileuploader doesn't use it
* The setting `FILE_FORM_UPLOAD_BACKEND` is removed
* If you use custom CSS, you might have to change it.
    * The HTML uses the prefix `dff` now.
