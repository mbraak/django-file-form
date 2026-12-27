# Details

## Include hidden fields

Make sure that hidden form fields are included:

```python
{% for hidden in form.hidden_fields %}
    {{ hidden }}
{% endfor %}
```

NB: it's possible that the hidden fields are already included; for example if you use `form.as_p`. Do not include the hidden fields twice.

The hidden field `form_id` must be unique per page load. Django-file-form uses it to find the uploaded files when the form is submitted, and to delete them afterwards. If two pages share a `form_id`, simultaneous uploads can get mixed up or deleted. The form generates a new value each time it's rendered, so don't copy the rendered HTML into a template, and don't cache the rendered form.

Also see the `testproject` directory in the repository.

## Temp upload dir must exist

Make sure the `FILE_FORM_UPLOAD_DIR` directory exists.

```python
temp_upload_dir = os.path.join(settings.MEDIA_ROOT, settings.FILE_FORM_UPLOAD_DIR)

if not os.path.exists(temp_upload_dir):
    os.mkdir(temp_upload_dir)
```

## Adding placeholder files

If you have used `django-file-form` to upload files, potentially have saved the files elsewhere, but would like to use `django-file-form` to edit (remove or replace) the original uploaded files and append new files, you can add information about the original uploaded files as placeholders to the `UploadedFileField`. More specifically, you can initialize your field with one or more `PlaceholderUploadedFile` as follows:

```python
from django_file_form.models import PlaceholderUploadedFile

initial["my_field"] = [PlaceholderUploadedFile("testfile1.png")]
```

You can also add options `size` and `file_id` to specify file size if the file does not exist locally, and an unique ID of the file, respectively.

```python
initial["my_field"] = [
    PlaceholderUploadedFile("testfile1.png", size=12394, file_id=my_file.pk)
]
```

The placeholder file will be listed, and will either be kept intact, or be removed. When you save the form, you will have to handle the placeholders as follows:

```python
for f in self.cleaned_data["my_field"]:
    if f.is_placeholder:
        # do nothing, or something with f.name or f.file_id
        continue
    # handle newly uploaded files as usual

# remove existing files if the placeholders are deleted
# ...
```

The server signs the ID, name and size of a placeholder with your `SECRET_KEY`. The form isn't valid if
a user changes them or adds another placeholder. The signature doesn't say to which form or user the
placeholder belongs, so check that `f.file_id` belongs to the object that is edited before you use it.

## Upload directly to AWS S3

`django-file-form` supports upload directly to AWS S3 compatible storages. The files will be uploaded
by clients directly to S3 through AJAX operations and return to the backend as `File` objects
with [`S3Boto3Storage`](https://django-storages.readthedocs.io/en/latest/backends/amazon-S3.html).

Required packages: `boto3` and `django_storages`.

To use this method, you will first need to make sure your S3 bucket is configured
to [allow upload to bucket directly](https://docs.aws.amazon.com/AmazonS3/latest/dev/cors.html),
[allow `PUT` method, and expose `ETag` header](https://uppy.io/docs/aws-s3-multipart/#S3-Bucket-Configuration).
You then need to define the following variables in `settings`

```
AWS_ACCESS_KEY_ID
AWS_SECRET_ACCESS_KEY
AWS_STORAGE_BUCKET_NAME
AWS_S3_REGION_NAME (optional)
AWS_S3_SIGNATURE_VERSION (optional)
AWS_S3_ENDPOINT_URL (optional)
```

or through environment variables with the same names as described
in [`django-storages` documentation](https://django-storages.readthedocs.io/en/latest/backends/amazon-S3.html).

If you are using `django-csp` for setting the Content Security Policy, then the following CORS settings are also needed in `settings`

```
CSP_DEFAULT_SRC = ("'none'",)
CSP_STYLE_SRC = ("'self'")
CSP_SCRIPT_SRC = ("'self'",)
CSP_FONT_SRC = ("'self'")
CSP_IMG_SRC = ("'self'",)
CSP_CONNECT_SRC = ("'self'", AWS_S3_ENDPOINT_URL)
```

where `AWS_S3_ENDPOINT_URL` is the AWS endpoint defined above.

Finally, you will need to define

```
s3_upload_dir = "user_or_form_specific_id"
```

in the form class or passed parameter `s3_upload_dir` to the constructor of the
form to inform the frontend to use the AJAX uploader for S3. The files will be
uploaded to

```
${FILE_FORM_UPLOAD_DIR}/${s3_upload_dir}/${random string}/${filename}
```

in the specified S3 bucket, where `s3_upload_dir` can be empty or a directory
specific to user or form. The random string makes sure that files with the same name
don't overwrite each other.

After form submission, the files will be returned as customized `S3Boto3StorageFile`
objects with `S3Boto3Storage` as its underlying storage. The objects will have attributes
`is_s3direct=True`, `is_placeholder=False`, and `original_name` which is the
name of the file that was uploaded. The key of the object on S3 is `f.name`. Reading from these objects will download the files
from S3.

If an uploaded file isn't in the bucket anymore, the form field gives a validation error with
the code `file_not_found`. This can happen when a form is submitted twice and the first time moved
or deleted the file. Note that S3 only reports that a file is missing if your credentials have the
`s3:ListBucket` permission. Without it, S3 responds with `403 Forbidden`, which is still raised as
a `ClientError`.

When an upload is completed, the server signs the key and the `ETag` of the file with your
`SECRET_KEY`. The form only accepts files with a valid signature, so a user can't get another file
in the bucket by changing the key in the form. A file without a valid signature gives the same
`file_not_found` error.

### Content type

The browser sends the content type of the file. For types that can contain scripts, such as HTML, SVG
and XML, the file is stored in S3 as `application/octet-stream`. Browsers then download the file
instead of opening it. This also applies to missing or invalid types.

This only applies to files that the browser uploads directly to S3, and only to the uploaded file in
`FILE_FORM_UPLOAD_DIR`:

- If you save the file to another storage, that storage sets the content type; for example, based on
  the file extension.
- Without JavaScript, the file is part of the form post. If you save it to S3 with `django-storages`,
  it keeps the content type from the browser, such as `text/html`. A user can always post the form
  this way.

So check the type of the files yourself if you serve them from a trusted domain, or let the browser
download them. For example, this storage adds a `Content-Disposition` header to the response of
presigned URLs:

```python
from storages.backends.s3boto3 import S3Boto3Storage


class DownloadS3Storage(S3Boto3Storage):
    def url(self, name, parameters=None, expire=None, http_method=None):
        parameters = {"ResponseContentDisposition": "attachment", **(parameters or {})}
        return super().url(name, parameters, expire, http_method)
```

This doesn't work for URLs without a signature; for example, if you use `AWS_S3_CUSTOM_DOMAIN` or
set `AWS_QUERYSTRING_AUTH` to `False`.

### Clean up unused files in S3

The `delete_unused_files` command doesn't delete files that are uploaded directly to S3. Use a
[lifecycle configuration](https://docs.aws.amazon.com/AmazonS3/latest/userguide/object-lifecycle-mgmt.html)
on the bucket instead:

```json
{
  "Rules": [
    {
      "ID": "abort-incomplete-uploads",
      "Status": "Enabled",
      "Filter": { "Prefix": "temp_uploads/" },
      "AbortIncompleteMultipartUpload": { "DaysAfterInitiation": 1 }
    },
    {
      "ID": "delete-unused-files",
      "Status": "Enabled",
      "Filter": { "Prefix": "temp_uploads/" },
      "Expiration": { "Days": 2 }
    }
  ]
}
```

- Change `temp_uploads/` to your `FILE_FORM_UPLOAD_DIR`, including the slash at the end.
- The first rule deletes the parts of uploads that are never completed. You don't see these parts in
  the list of files, but you do pay for them. `FILE_FORM_MAX_UPLOAD_SIZE` doesn't limit them,
  because the real size is only checked when an upload is completed.
- The second rule deletes uploaded files; for example, when the form is never submitted. **Only use
  this rule if your code copies or moves the files to another directory when the form is saved.**
  Otherwise, it also deletes the files that you want to keep.

You can add the rules in the S3 console, or save the configuration as `lifecycle.json` and use the
AWS command line. This command replaces all existing lifecycle rules of the bucket, so check those first:

```shell
aws s3api get-bucket-lifecycle-configuration --bucket my-bucket
aws s3api put-bucket-lifecycle-configuration --bucket my-bucket \
  --lifecycle-configuration file://lifecycle.json
```

Other S3 compatible storages can support different rules; see their documentation.

## Accept attribute

You can add an accept attribute to the file input using the `accept` parameter on `UploadedFileField`:

```
file = UploadedFileField(accept='image/*,.pdf')
```

## Maximum number of files

Use the `max_files` parameter of `MultipleUploadedFileField` to limit the number of files:

```python
input_file = MultipleUploadedFileField(max_files=5)
```

- The default is `None`: no maximum.
- The existing files and placeholders are also counted.
- The number of files is checked when the form is submitted. The files are already uploaded then, so this doesn't limit how many files a user can upload to the server.
- If there are already too many files, the form is still valid when the user doesn't add files.
- Use the `too_many_files` key of `error_messages` to change the message; `{max}` is replaced by the maximum.

## Additional file metadata

If you want to add and maintain additional metadata such as short descriptions and
categories of uploaded files, you can use the `.metadata` field of uploaded files.
More specifically, the AJAX uploader has a hidden field called `metadata` (with form
specific prefix) with its `data` being the `JSON.dump`ed meta data of all files. The
data should be in the format of

```
{
  'filename1': value1,
  'filename2': value2
}
```

To add metadata to uploaded files, you will need to listen to events triggered after the
additional and removal of file list (see "JavaScript events" for details) to add your own
widgets and event handlers to update the `data` of this hidden field.

Upon form submission, `django-file-form` retrieves the data and assign them to returned file
objects with matching filename (could be of placeholder and other types) as `f.metadata`.

## Cache

Django-file-form uses the Django cache for storing data while uploading files.

- Only meta data of the file is stored (including the upload progress), not contents of the file.
- The default cache timeout is 24 hours. An upload will fail if it takes longer than that. The tus responses include an `Upload-Expires` header with this time.
- The timeout is configurable using the `FILE_FORM_CACHE_TIMEOUT` setting. See the 'Python settings' section.
- The cache backend is configurable using `FILE_FORM_CACHE`.
- In production, the cache must be shared between all processes and servers. Don't use local-memory caching (Django's default). See 'Multiple processes or servers' in the 'Production' section.
- The cache is also used to lock an upload while a chunk is written or the upload is deleted, so concurrent requests for the same upload can't corrupt it. A chunk request for a locked upload gets a `423 Locked` response; the client retries it automatically, using the `retryDelays` JavaScript option (default `[0, 1000, 3000, 5000]`). A delete request waits up to 5 seconds for the lock before responding with `423 Locked`. Locking relies on `cache.add` being atomic, which is the case for the Memcached, Redis, database and local memory backends, but not for the file based cache.

## Checksums

The tus upload endpoint supports the tus [checksum extension](https://tus.io/protocols/resumable-upload#checksum). A client can send an `Upload-Checksum` header with each chunk, for example `Upload-Checksum: sha1 <base64 encoded digest>`. The supported algorithms are `md5`, `sha1`, `sha256` and `sha512`.

- If the checksum doesn't match, the chunk is discarded and the response is `460 Checksum Mismatch`. The client can then send the chunk again.
- If the algorithm is not supported or the header is invalid, the response is `400 Bad Request`.

The JavaScript client of django-file-form (`tus-js-client`) doesn't send checksums; this is for other tus clients.

## Disabled property

Make the input disabled by setting the `disabled` attribute.

```python
class ExampleForm(FileFormMixin, Form):
    input_file = UploadedFileField(disabled=True)
```

Also possible: make the field disabled in the constructor.

```python
def __init__(self, *args, **kwargs):
    super().__init__(*args, **kwargs)

    self.fields["input_file"].disabled = True
```

## Production

### Multiple processes or servers

A file is uploaded in several requests (chunks), and these requests can be handled by different WSGI processes or servers. The upload progress is stored in the Django cache and the uploaded data in the `FILE_FORM_UPLOAD_DIR` directory, so all processes and servers must share both.

**Use a shared cache**

Don't use local-memory caching for `FILE_FORM_CACHE`. Each process has its own local-memory cache, so a chunk that is handled by another process than the first one fails, and the locking of concurrent requests doesn't work.

- Django's default cache is local-memory caching. If you haven't configured `CACHES`, you are using it.
- Most WSGI servers (for example Gunicorn and uWSGI) run multiple processes.
- During development, `runserver` runs a single process, so local-memory caching works there.

Use a cache that is shared between processes and supports an atomic `cache.add`:

| Backend                       | Shared                       | Notes                                                                               |
| ----------------------------- | ---------------------------- | ----------------------------------------------------------------------------------- |
| Database (`DatabaseCache`)    | ✅                           | Data is kept until it expires. A good default if you don't have Redis or Memcached. |
| Redis (`RedisCache`)          | ✅                           | Make sure Redis doesn't evict keys before they expire (see `maxmemory-policy`).     |
| Memcached                     | ✅                           | Memcached evicts keys when it runs out of memory, which makes running uploads fail. |
| File based (`FileBasedCache`) | Only on a shared file system | `cache.add` is not atomic, so locking is not reliable. Not recommended.             |
| Local memory (`LocMemCache`)  | ❌                           | Only works with a single process.                                                   |

The data must stay in the cache until the upload expires (`FILE_FORM_CACHE_TIMEOUT`, default 24 hours). Don't call `cache.clear()` on this cache while uploads are in progress.

You can use a separate cache for django-file-form, for example the database cache:

```python
CACHES = {
    "default": {
        "BACKEND": "django.core.cache.backends.locmem.LocMemCache",
    },
    "file_form": {
        "BACKEND": "django.core.cache.backends.db.DatabaseCache",
        "LOCATION": "file_form_cache",
    },
}

FILE_FORM_CACHE = "file_form"
```

Create the cache table with `python manage.py createcachetable`.

**Use a shared upload directory**

If you run multiple servers, `FILE_FORM_UPLOAD_DIR` must be on a file system that is shared between them (for example NFS), because each chunk is appended to the same file. Alternatively, configure your load balancer to send all requests of a user to the same server (sticky sessions).

The final storage of uploaded files (`FILE_FORM_TEMP_STORAGE`) can be any Django storage, for example S3.

### Maximum size of uploaded chunk

Files are uploaded in chunks; the default size of a chunk is 2.5 MB. Your production setup must allow for uploads of this size.

- It's possible that you use a reverse proxy server that has a maximum file upload size. For example, Nginx has the `client_max_body_size` option.
- Django has the `DATA_UPLOAD_MAX_MEMORY_SIZE` option, which also limits the upload size.
- You can change the maximum chunk size with the `chunkSize` option in JavaScript. See the 'JavaScript options' section in this documentation.
