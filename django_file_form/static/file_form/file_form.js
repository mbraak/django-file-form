(function () {

  const findForm = element => {
    const parent = element.parentElement;
    if (!parent) {
      return null;
    }
    if (parent.tagName === "FORM") {
      return parent;
    }
    return findForm(parent);
  };
  const unique = values => Array.from(new Set(values));
  const autoInitFileForms = () => {
    const forms = unique(Array.from(document.querySelectorAll(".dff-uploader")).map(findForm));
    for (const form of forms) {
      if (form) {
        window.initUploadFields(form);
      }
    }
  };

  const parseInputAccept = inputAccept => {
    const extensions = [];
    const mimeTypes = [];
    const fileTypes = inputAccept.split(",").map(fileType => fileType.trim().toLowerCase()).filter(Boolean);
    for (const fileType of fileTypes) {
      if (fileType.startsWith(".")) {
        extensions.push(fileType);
      } else {
        mimeTypes.push(fileType);
      }
    }
    return [extensions, mimeTypes];
  };

  // Matches a MIME type against a pattern from the accept attribute.
  // The pattern is a full MIME type ('text/plain') or uses a wildcard for the
  // type or subtype ('image/*', '*/*').
  const matchesMimeType = (mimeType, pattern) => {
    const [type, subtype] = mimeType.split("/");
    const [patternType, patternSubtype] = pattern.split("/");
    const matchesPart = (part, patternPart) => patternPart === "*" || part !== undefined && part === patternPart;
    return matchesPart(type, patternType) && matchesPart(subtype, patternSubtype);
  };
  class AcceptedFileTypes {
    _extensions;
    _mimeTypes;
    constructor(inputAccept) {
      const [extensions, mimeTypes] = parseInputAccept(inputAccept);
      this._extensions = extensions;
      this._mimeTypes = mimeTypes;
    }
    _isAccepted(file) {
      if (this._extensions.length === 0 && this._mimeTypes.length === 0) {
        return true;
      }
      return this._isMimeTypeAccepted(file.type) || this._isExtensionAccepted(file.name);
    }
    _isExtensionAccepted(fileName) {
      const lowerCaseFileName = fileName.toLowerCase();
      return this._extensions.some(extension => lowerCaseFileName.endsWith(extension));
    }
    _isMimeTypeAccepted(mimeType) {
      if (!mimeType) {
        return false;
      }
      const lowerCaseMimeType = mimeType.toLowerCase();
      return this._mimeTypes.some(pattern => matchesMimeType(lowerCaseMimeType, pattern));
    }
  }

  const getEntriesFromDirectory = async directoryEntry => new Promise((resolve, reject) => {
    directoryEntry.createReader().readEntries(resolve, reject);
  });
  const getFileFromFileSystemFileEntry = async fileEntry => new Promise((resolve, reject) => {
    fileEntry.file(resolve, reject);
  });
  const getFilesFromFileSystemEntries = async entries => {
    const result = [];
    for (const entry of entries) {
      const filesFromEntry = await getFilesFromFileSystemEntry(entry);
      result.push(...filesFromEntry);
    }
    return result;
  };
  const getFilesFromFileSystemEntry = async entry => {
    const result = [];
    if (entry.isFile) {
      const file = await getFileFromFileSystemFileEntry(entry);
      result.push(file);
    } else if (entry.isDirectory) {
      const entriesFromDirectory = await getEntriesFromDirectory(entry);
      const files = await getFilesFromFileSystemEntries(entriesFromDirectory);
      result.push(...files);
    }
    return result;
  };
  const getFilesFromDataTransfer = async dataTransfer => {
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- items is missing in older browsers
    if (dataTransfer.items) {
      const files = [];
      for (const item of dataTransfer.items) {
        const fileSystemEntry = item.webkitGetAsEntry();
        if (fileSystemEntry) {
          const filesFromEntry = await getFilesFromFileSystemEntry(fileSystemEntry);
          files.push(...filesFromEntry);
        } else {
          const file = item.getAsFile();
          if (file) {
            files.push(file);
          }
        }
      }
      return files;
    } else {
      // backwards compatibility
      return [...dataTransfer.files];
    }
  };
  class DropArea {
    _acceptedFileTypes;
    _container;
    _onUploadFiles;
    _renderer;
    constructor({
      _container: container,
      _inputAccept: inputAccept,
      _onUploadFiles: onUploadFiles,
      _renderer: renderer
    }) {
      this._container = container;
      this._onUploadFiles = onUploadFiles;
      this._acceptedFileTypes = new AcceptedFileTypes(inputAccept);
      this._renderer = renderer;
      container.addEventListener("dragenter", () => {
        container.classList.add("dff-dropping");
      });
      container.addEventListener("dragleave", () => {
        container.classList.remove("dff-dropping");
      });
      container.addEventListener("dragover", e => {
        container.classList.add("dff-dropping");
        e.preventDefault();
      });
      container.addEventListener("drop", this._onDrop);
    }
    _onDrop = e => {
      const dragEvent = e;
      this._container.classList.remove("dff-dropping");
      dragEvent.preventDefault();
      dragEvent.stopPropagation();
      const uploadFiles = async () => {
        try {
          if (dragEvent.dataTransfer) {
            const files = await getFilesFromDataTransfer(dragEvent.dataTransfer);
            const acceptedFiles = [];
            const invalidFiles = [];
            for (const file of files) {
              if (this._acceptedFileTypes._isAccepted(file)) {
                acceptedFiles.push(file);
              } else {
                invalidFiles.push(file);
              }
            }
            this._renderer._setErrorInvalidFiles(invalidFiles);
            void this._onUploadFiles(acceptedFiles);
          }
        } catch (error) {
          console.error(error);
        }
      };
      void uploadFiles();
    };
  }

  const formatBytes = (bytes, decimals) => {
    if (bytes === 0) {
      return "0 Bytes";
    }
    const k = 1024;
    const dm = decimals;
    const sizes = ["Bytes", "KB", "MB", "GB"];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    const n = Number.parseFloat((bytes / k ** i).toFixed(dm));
    const size = sizes[i];
    if (size == null) {
      return "";
    } else {
      return `${n.toString()} ${size}`;
    }
  };
  const getInputNameWithPrefix = (fieldName, prefix) => prefix ? `${prefix}-${fieldName}` : fieldName;
  const getInputNameWithoutPrefix = (fieldName, prefix) => prefix ? fieldName.slice(prefix.length + 1) : fieldName;
  const findInput = (form, fieldName, prefix) => {
    const inputNameWithPrefix = getInputNameWithPrefix(fieldName, prefix);
    const input = form.querySelector(`[name="${CSS.escape(inputNameWithPrefix)}"]`);
    if (!input) {
      return null;
    }
    return input;
  };
  const getUploadsFieldName = (fieldName, prefix) => `${getInputNameWithoutPrefix(fieldName, prefix)}-uploads`;
  const getInputValueForFormAndPrefix = (form, fieldName, prefix) => findInput(form, fieldName, prefix)?.value;
  const getMetadataFieldName = (fieldName, prefix) => `${getInputNameWithoutPrefix(fieldName, prefix)}-metadata`;

  let nextId = 0;
  const createId = prefix => {
    nextId += 1;
    return `${prefix}-${nextId.toString()}`;
  };
  class RenderUploadFile {
    _container;
    _clickableFilenames;
    _errors;
    _input;
    // Whether this code set aria-invalid on the input, and not the server
    _isInvalidSetHere = false;
    _status;
    _translations;
    constructor({
      _clickableFilenames: clickableFilenames = false,
      _input: input,
      _parent: parent,
      _skipRequired: skipRequired,
      _translations: translations
    }) {
      this._clickableFilenames = clickableFilenames;
      this._container = this._createFilesContainer(parent);
      this._labelFilesContainer(input);
      this._errors = this._createErrorContainer(parent);
      this._describeInputWithErrors(input);
      this._status = this._createStatusContainer(parent);
      this._input = input;
      this._translations = translations;
      if (skipRequired) {
        this._input.required = false;
      }
    }
    _addNewUpload(filename, uploadIndex) {
      const div = this._addFile(filename, uploadIndex);
      const progressSpan = document.createElement("span");
      progressSpan.className = "dff-progress";
      progressSpan.setAttribute("role", "progressbar");
      progressSpan.setAttribute("aria-label", this._formatTranslation("Upload progress for {filename}", filename));
      progressSpan.setAttribute("aria-valuemin", "0");
      progressSpan.setAttribute("aria-valuemax", "100");
      progressSpan.setAttribute("aria-valuenow", "0");
      const innerSpan = document.createElement("span");
      innerSpan.className = "dff-progress-inner";
      progressSpan.append(innerSpan);
      div.append(progressSpan);
      div.append(this._createButton("dff-cancel", this._getTranslation("Cancel"), uploadIndex));
      return div;
    }
    _addUploadedFile(filename, uploadIndex, filesize) {
      const element = this._addFile(filename, uploadIndex);
      this._setSuccess(uploadIndex, filesize);
      return element;
    }

    // Tells screen reader users what happened to a file: the status element is a
    // live region, which is read out when its text changes.
    _announce(key, filename) {
      this._status.replaceChildren(document.createTextNode(this._formatTranslation(key, filename)));
    }
    _clearInput() {
      this._input.value = "";
    }

    // With moveFocus, the focus goes to the next file, the previous file or the
    // input, instead of being lost when the element that has it is removed.
    _deleteFile(index, moveFocus = false) {
      const div = this._findFileDiv(index);
      if (!div) {
        return;
      }
      const focusTarget = moveFocus && this._mayMoveFocus(div) ? this._findFocusTarget(div) : null;
      div.remove();
      focusTarget?.focus();
    }
    _disableCancel(index) {
      const cancelButton = this._findCancelButton(index);
      if (cancelButton) {
        this._setButtonDisabled(cancelButton, true);
      }
    }
    _disableDelete(index) {
      const deleteButton = this._findDeleteButton(index);
      if (deleteButton) {
        this._setButtonDisabled(deleteButton, true);
      }
    }
    _findFileDiv(index) {
      return this._container.querySelector(`.dff-file-id-${index.toString()}`);
    }
    _removeDropHint() {
      const dropHint = this._container.querySelector(".dff-drop-hint");
      if (dropHint) {
        dropHint.remove();
      }
    }
    _renderDropHint() {
      if (this._container.querySelector(".dff-drop-hint")) {
        return;
      }
      const dropHint = document.createElement("div");
      dropHint.className = "dff-drop-hint";
      // Dropping only works with a mouse, and the files container is a list,
      // which may only contain list items
      dropHint.setAttribute("aria-hidden", "true");
      this._setTextContent(dropHint, this._getTranslation("Drop your files here"));
      this._container.append(dropHint);
    }
    _setDeleteFailed(index, moveFocus = false) {
      this._setErrorMessage(index, this._getTranslation("Delete failed"));
      this._enableDelete(index);
      const div = this._findFileDiv(index);

      // Disabling the delete button may have taken the focus away from it
      if (moveFocus && div && this._mayMoveFocus(div)) {
        this._findDeleteButton(index)?.focus();
      }
    }
    _setError(index) {
      this._setErrorMessage(index, this._getTranslation("Upload failed"));
      const el = this._findFileDiv(index);
      if (el) {
        el.classList.add("dff-upload-fail");
      }
      this._removeProgress(index);
      this._removeCancel(index);
    }
    _setErrorInvalidFiles(files) {
      this._clearInput();
      if (files.length === 0) {
        this._errors.replaceChildren();
        this._setInputInvalid(false);
        return;
      }
      const errorsMessages = document.createElement("ul");
      for (const file of files) {
        const msg = document.createElement("li");
        const invalidFileTypeMessage = this._getTranslation("Invalid file type");
        this._setTextContent(msg, `${file.name}: ${invalidFileTypeMessage}`);
        msg.className = "dff-error";
        errorsMessages.append(msg);
      }
      this._errors.replaceChildren(errorsMessages);
      this._setInputInvalid(true);
    }
    _setSuccess(index, size) {
      const el = this._findFileDiv(index);
      if (el) {
        el.classList.add("dff-upload-success");
        if (this._clickableFilenames) {
          this._makeFilenameClickable(el, index);
        }
        if (size != null) {
          const fileSizeInfo = document.createElement("span");
          this._setTextContent(fileSizeInfo, formatBytes(size, 2));
          fileSizeInfo.className = "dff-filesize";
          el.append(fileSizeInfo);
        }
        el.append(this._createButton("dff-delete", this._getTranslation("Delete"), index));
      }
      this._removeProgress(index);
      this._removeCancel(index);
    }
    _updateProgress(index, percentage) {
      const el = this._container.querySelector(`.dff-file-id-${index.toString()}`);
      const progressSpan = el?.querySelector(".dff-progress");
      if (!progressSpan) {
        return;
      }
      progressSpan.setAttribute("aria-valuenow", percentage);
      const innerProgressSpan = progressSpan.querySelector(".dff-progress-inner");
      if (innerProgressSpan) {
        innerProgressSpan.style.width = `${percentage}%`;
      }
    }
    _addFile(filename, uploadIndex) {
      const div = document.createElement("div");
      div.className = `dff-file dff-file-id-${uploadIndex.toString()}`;
      div.setAttribute("role", "listitem");
      const nameSpan = document.createElement("span");
      nameSpan.textContent = filename;
      nameSpan.className = "dff-filename";
      nameSpan.dataset.index = uploadIndex.toString();
      div.append(nameSpan);
      this._container.append(div);
      this._input.required = false;
      return div;
    }
    _createButton(className, text, uploadIndex) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = className;
      button.dataset.index = uploadIndex.toString();
      this._setTextContent(button, text);
      return button;
    }
    _createErrorContainer = parent => {
      const div = document.createElement("div");
      div.className = "dff-invalid-files";
      div.setAttribute("role", "alert");
      parent.append(div);
      return div;
    };
    _createFilesContainer = parent => {
      const div = document.createElement("div");
      div.className = "dff-files";
      div.setAttribute("role", "list");
      parent.append(div);
      return div;
    };
    _createStatusContainer = parent => {
      const div = document.createElement("div");
      div.className = "dff-status";
      div.setAttribute("role", "status");
      parent.append(div);
      return div;
    };

    // A screen reader reads the errors when the input has the focus. Django may
    // have set aria-describedby already, for the help text.
    _describeInputWithErrors(input) {
      this._errors.id = createId("dff-errors");
      const describedBy = input.getAttribute("aria-describedby");
      input.setAttribute("aria-describedby", describedBy ? `${describedBy} ${this._errors.id}` : this._errors.id);
    }
    _enableDelete(index) {
      const deleteButton = this._findDeleteButton(index);
      if (deleteButton) {
        this._setButtonDisabled(deleteButton, false);
      }
    }
    _findCancelButton(index) {
      const el = this._findFileDiv(index);
      if (!el) {
        return null;
      }
      return el.querySelector(".dff-cancel");
    }
    _findDeleteButton(index) {
      const div = this._findFileDiv(index);
      if (!div) {
        return div;
      }
      return div.querySelector(".dff-delete");
    }

    // The delete or cancel button of the next file, or else of the previous file,
    // or else the input. Landing on the same kind of button makes it easy to
    // remove several files in a row.
    _findFocusTarget(div) {
      const siblings = Array.from(this._container.querySelectorAll(".dff-file"));
      const index = siblings.indexOf(div);
      const candidates = [...siblings.slice(index + 1), ...siblings.slice(0, index).reverse()];
      for (const candidate of candidates) {
        const button = candidate.querySelector(".dff-delete:enabled, .dff-cancel:enabled") ?? candidate.querySelector("button:enabled");
        if (button) {
          return button;
        }
      }
      return this._input;
    }
    _formatTranslation(key, filename) {
      // A replacer function, so that "$&" in the filename is not a pattern
      return this._getTranslation(key).replace("{filename}", () => filename);
    }
    _getTranslation(key) {
      return this._translations[key] ?? key;
    }

    // Names the list of files after the label of the field, so that the lists
    // of several fields can be told apart. A label that wraps the input is
    // skipped: its name would include the text of the input itself.
    _labelFilesContainer(input) {
      const label = input.labels?.[0];
      if (!label || label.contains(input)) {
        return;
      }
      if (!label.id) {
        label.id = createId("dff-label");
      }
      this._container.setAttribute("aria-labelledby", label.id);
    }

    // A filename that can be clicked is a button, so that it can be reached and
    // pressed with the keyboard
    _makeFilenameClickable(el, index) {
      const nameSpan = el.querySelector("span.dff-filename");
      if (nameSpan) {
        nameSpan.replaceWith(this._createButton("dff-filename", nameSpan.textContent, index));
      }
    }

    // Only when the focus is still in the file, or was lost because a button in
    // it was disabled: the focus is not taken away from somewhere else.
    _mayMoveFocus(div) {
      const active = document.activeElement;
      return active == null || active === document.body || div.contains(active);
    }
    _removeCancel(index) {
      const cancelButton = this._findCancelButton(index);
      if (cancelButton) {
        cancelButton.remove();
      }
    }
    _removeProgress(index) {
      const el = this._findFileDiv(index);
      if (el) {
        const progressSpan = el.querySelector(".dff-progress");
        if (progressSpan) {
          progressSpan.remove();
        }
      }
    }
    _setButtonDisabled(button, disabled) {
      button.disabled = disabled;
      // Keep the class for existing stylesheets
      button.classList.toggle("dff-disabled", disabled);
    }
    _setErrorMessage(index, message) {
      const el = this._findFileDiv(index);
      if (!el) {
        return;
      }
      const originalMessageSpan = el.querySelector(".dff-error");
      if (originalMessageSpan) {
        originalMessageSpan.remove();
      }
      const span = document.createElement("span");
      span.classList.add("dff-error");
      this._setTextContent(span, message);
      el.append(span);
    }

    // Django sets aria-invalid when the server rejected the field; that is left
    // alone
    _setInputInvalid(invalid) {
      if (invalid) {
        if (this._input.getAttribute("aria-invalid") !== "true") {
          this._input.setAttribute("aria-invalid", "true");
          this._isInvalidSetHere = true;
        }
      } else if (this._isInvalidSetHere) {
        this._input.removeAttribute("aria-invalid");
        this._isInvalidSetHere = false;
      }
    }
    _setTextContent(element, text) {
      element.append(document.createTextNode(text));
    }
  }

  // Upload data that is exchanged with the server as JSON in the '<field>-uploads'
  // input. Keep these in sync with the TypedDicts in django_file_form/uploaded_file.py.

  // Wait times in ms before retrying a failed request; there is one retry for each value
  const DEFAULT_RETRY_DELAYS = [0, 1000, 3000, 5000];
  let BaseUpload$1 = class BaseUpload {
    name;
    status;
    type;
    uploadIndex;
    constructor({
      _name: name,
      _status: status,
      _type: type,
      _uploadIndex: uploadIndex
    }) {
      this.name = name;
      this.status = status;
      this.type = type;
      this.uploadIndex = uploadIndex;
    }
    async abort() {
      //
    }
    async delete() {
      //
    }

    /**
     * Not part of the public API, so its name may be mangled.
     * @internal
     */
  };

  // The request bodies of createMultipartUpload and completeMultipartUpload are
  // checked by the S3 views; keep them in sync with the TypedDicts in
  // django_file_form/s3_multipart/views.py

  const MB = 1024 * 1024;

  // A response with an error status from the S3 views of django-file-form
  class RequestError extends Error {
    _status;
    constructor(status) {
      super(`S3 upload request failed with status ${status.toString()}`);
      this._status = status;
    }
  }

  // Server errors, timeouts and rate limiting are temporary, so the request can be retried
  const isRetryableStatus = status => status === 408 || status === 429 || status >= 500;

  // Can a failed request to the S3 views be retried?
  // - fetch rejects with a TypeError on a network error
  const isRetryableRequestError = error => error instanceof RequestError ? isRetryableStatus(error._status) : error instanceof TypeError;

  // Reject if the response has an error status; otherwise return the JSON data
  const getJsonData = async response => {
    if (!response.ok) {
      throw new RequestError(response.status);
    }
    return await response.json();
  };
  const abortMultipartUpload = ({
    _csrfToken: csrfToken,
    _endpoint: endpoint,
    _key: key,
    _uploadId: uploadId
  }) => {
    const filename = encodeURIComponent(key);
    const uploadIdEnc = encodeURIComponent(uploadId);
    const headers = new Headers({
      "X-CSRFToken": csrfToken
    });
    const url = `${endpoint}${uploadIdEnc}/?key=${filename}`;
    return fetch(url, {
      headers: headers,
      method: "delete"
    }).then(getJsonData);
  };
  const completeMultipartUpload = ({
    _csrfToken: csrfToken,
    _endpoint: endpoint,
    _key: key,
    _parts: parts,
    _uploadId: uploadId
  }) => {
    const filename = encodeURIComponent(key);
    const uploadIdEnc = encodeURIComponent(uploadId);
    const headers = new Headers({
      "X-CSRFToken": csrfToken
    });
    const url = `${endpoint}${uploadIdEnc}/complete?key=${filename}`;
    return fetch(url, {
      body: JSON.stringify({
        parts: parts
      }),
      headers: headers,
      method: "post"
    }).then(getJsonData);
  };
  const createMultipartUpload = ({
    _csrfToken: csrfToken,
    _endpoint: endpoint,
    _file: file,
    _s3UploadDir: s3UploadDir
  }) => {
    const headers = new Headers({
      accept: "application/json",
      "content-type": "application/json",
      "X-CSRFToken": csrfToken
    });
    return fetch(endpoint, {
      body: JSON.stringify({
        contentType: file.type,
        filename: file.name,
        s3UploadDir: s3UploadDir
      }),
      headers: headers,
      method: "post"
    }).then(getJsonData);
  };
  const getChunkSize = file => Math.ceil(file.size / 10000);
  const prepareUploadPart = ({
    _csrfToken: csrfToken,
    _endpoint: endpoint,
    _key: key,
    _number: number,
    _uploadId: uploadId
  }) => {
    const filename = encodeURIComponent(key);
    const uploadIdEnc = encodeURIComponent(uploadId);
    const headers = new Headers({
      "X-CSRFToken": csrfToken
    });
    const url = `${endpoint}${uploadIdEnc}/${number.toString()}?key=${filename}`;
    return fetch(url, {
      headers: headers
    }).then(getJsonData);
  };
  const remove = (arr, el) => {
    const i = arr.indexOf(el);
    if (i !== -1) {
      arr.splice(i, 1);
    }
  };

  // The following code is adapted from https://github.com/transloadit/uppy/blob/master/packages/%40uppy/aws-s3-multipart/src/MultipartUploader.js
  // which is released under a MIT License (https://github.com/transloadit/uppy/blob/master/LICENSE)


  // The multipart upload after it is created

  class S3Upload extends BaseUpload$1 {
    _onError;
    _onProgress;
    _onSuccess;

    // Ends the wait for a retry early
    _cancelRetryWait;
    _chunks;
    _createdPromise;
    _csrfToken;
    _endpoint;
    _file;
    _key;
    _parts;
    _retryDelays;
    _retryTimeout;
    _s3UploadDir;
    // Set when the upload is aborted or has failed; no more requests are started
    _stopped;
    _uploadId;
    _uploading;
    constructor({
      _csrfToken: csrfToken,
      _endpoint: endpoint,
      _file: file,
      _retryDelays: retryDelays,
      _s3UploadDir: s3UploadDir,
      _uploadIndex: uploadIndex
    }) {
      super({
        _name: file.name,
        _status: "uploading",
        _type: "s3",
        _uploadIndex: uploadIndex
      });
      this._csrfToken = csrfToken;
      this._endpoint = endpoint;
      this._file = file;
      this._retryDelays = retryDelays ?? DEFAULT_RETRY_DELAYS;
      this._s3UploadDir = s3UploadDir;
      this._stopped = false;
      this._key = null;
      this._uploadId = null;
      this._parts = [];

      // Do `this.createdPromise.then(OP)` to execute an operation `OP` _only_ if the
      // upload was created already. That also ensures that the sequencing is right
      // (so the `OP` definitely happens if the upload is created).
      //
      // This mostly exists to make `abortUpload` work well: only sending the abort request if
      // the upload was already created, and if the createMultipartUpload request is still in flight,
      // aborting it immediately after it finishes.
      this._createdPromise = Promise.reject(new Error("Upload not created"));
      this._chunks = [];
      this._uploading = [];
      this._onError = undefined;
      this._onProgress = undefined;
      this._onSuccess = undefined;
      this._initChunks();
      this._createdPromise.catch(() => ({})); // silence uncaught rejection warning
    }
    async abort() {
      this._stopped = true;
      clearTimeout(this._retryTimeout);
      this._cancelRetryWait?.();
      for (const xhr of this._uploading.slice()) {
        xhr.abort();
      }
      this._uploading = [];

      // If creating the upload failed, there is nothing to abort
      await this._createdPromise.catch(() => undefined);
      await this._abortMultipartUpload();
    }
    delete() {
      return Promise.resolve();
    }
    getId() {
      return this._uploadId ?? undefined;
    }
    _getInitialFile() {
      return {
        id: this._uploadId ?? "",
        name: this._key ?? "",
        original_name: this._file.name,
        size: this._file.size,
        type: "s3"
      };
    }
    getSize() {
      return this._file.size;
    }
    _start() {
      void this._createUpload();
    }
    async _abortMultipartUpload() {
      if (this._key && this._uploadId) {
        await abortMultipartUpload({
          _csrfToken: this._csrfToken,
          _endpoint: this._endpoint,
          _key: this._key,
          _uploadId: this._uploadId
        });
      }
    }
    _completeUpload(upload) {
      // Parts may not have completed uploading in sorted order, if limit > 1.
      this._parts.sort((a, b) => a.PartNumber - b.PartNumber);
      return this._requestWithRetries(() => completeMultipartUpload({
        _csrfToken: this._csrfToken,
        _endpoint: this._endpoint,
        _key: upload._key,
        _parts: this._parts,
        _uploadId: upload._uploadId
      })).then(() => {
        if (this._onSuccess) {
          this._onSuccess();
        }
      }, err => {
        this._handleError(err);
      });
    }
    _createUpload() {
      this._createdPromise = this._requestWithRetries(() => createMultipartUpload({
        _csrfToken: this._csrfToken,
        _endpoint: this._endpoint,
        _file: this._file,
        _s3UploadDir: this._s3UploadDir
      }));
      return this._createdPromise.then(result => {
        const valid = typeof result === "object" && result && typeof result.uploadId === "string" && typeof result.key === "string";
        if (!valid) {
          throw new TypeError("AwsS3/Multipart: Got incorrect result from `createMultipartUpload()`, expected an object `{ uploadId, key }`.");
        }
        this._key = result.key;
        this._uploadId = result.uploadId;
        this._uploadParts({
          _key: result.key,
          _uploadId: result.uploadId
        });
      }).catch(err => {
        this._handleError(err);
      });
    }

    // The upload has failed and can't be continued.
    // An error after the upload is aborted or has already failed is ignored.
    _handleError(error) {
      if (this._stopped) {
        return;
      }
      this._stopped = true;

      // Remove the parts that are already uploaded from S3. This is cleanup, so a
      // failure is ignored; the upload has already failed.
      this._abortMultipartUpload().catch(() => undefined);
      if (this._onError) {
        this._onError(error);
      } else {
        throw error;
      }
    }
    _initChunks() {
      const chunks = [];
      const desiredChunkSize = getChunkSize(this._file);
      // at least 5MB per request, at most 10k requests
      const minChunkSize = Math.max(5 * MB, Math.ceil(this._file.size / 10000));
      const chunkSize = Math.max(desiredChunkSize, minChunkSize);
      for (let i = 0; i < this._file.size; i += chunkSize) {
        const end = Math.min(this._file.size, i + chunkSize);
        chunks.push({
          _blob: this._file.slice(i, end),
          _done: false,
          _partNumber: chunks.length + 1,
          _uploaded: 0
        });
      }
      this._chunks = chunks;
    }
    _onPartComplete(upload, chunk, etag) {
      chunk._done = true;
      this._parts.push({
        ETag: etag,
        PartNumber: chunk._partNumber
      });
      this._uploadParts(upload);
    }
    _onPartProgress(chunk, sent) {
      chunk._uploaded = sent;
      if (this._onProgress) {
        const totalUploaded = this._chunks.reduce((n, c) => n + c._uploaded, 0);
        this._onProgress(totalUploaded, this._file.size);
      }
    }

    // Send a request to the S3 views; retry it after a temporary error
    async _requestWithRetries(request) {
      for (let attempt = 0;; attempt += 1) {
        try {
          return await request();
        } catch (error) {
          const delay = this._retryDelays[attempt];
          if (this._stopped || delay === undefined || !isRetryableRequestError(error)) {
            throw error;
          }
          const waited = await this._waitForRetry(delay);
          if (!waited) {
            throw error;
          }
        }
      }
    }

    // Retry uploading a part after a temporary error, or fail the upload.
    // A retry requests a new URL for the part, because the previous one may have expired.
    _retryPartOrFail(upload, chunk, attempt, error, retryable) {
      if (this._stopped) {
        return;
      }
      const delay = this._retryDelays[attempt];
      if (!retryable || delay === undefined) {
        this._handleError(error);
        return;
      }

      // The data of the failed attempt is sent again
      this._onPartProgress(chunk, 0);
      void this._waitForRetry(delay).then(waited => {
        if (waited) {
          void this._uploadPart(upload, chunk, attempt + 1);
        }
      });
    }

    // attempt: 0 for the first attempt, 1 for the first retry, etc.
    async _uploadPart(upload, chunk, attempt) {
      let result;
      try {
        result = await prepareUploadPart({
          _csrfToken: this._csrfToken,
          _endpoint: this._endpoint,
          _key: upload._key,
          _number: chunk._partNumber,
          _uploadId: upload._uploadId
        });
      } catch (error) {
        this._retryPartOrFail(upload, chunk, attempt, error, isRetryableRequestError(error));
        return;
      }
      if (this._stopped) {
        return;
      }
      const valid = typeof result === "object" && typeof result.url === "string";
      if (!valid) {
        this._handleError(new TypeError("AwsS3/Multipart: Got incorrect result from `prepareUploadPart()`, expected an object `{ url }`."));
        return;
      }
      this._uploadPartBytes(upload, chunk, result.url, attempt);
    }
    _uploadPartBytes(upload, chunk, url, attempt) {
      const xhr = new XMLHttpRequest();
      xhr.open("PUT", url, true);
      xhr.responseType = "text";
      this._uploading.push(xhr);
      xhr.upload.addEventListener("progress", ev => {
        this._onPartProgress(chunk, ev.loaded);
      });
      xhr.addEventListener("abort", () => {
        remove(this._uploading, xhr);
      });
      xhr.addEventListener("load", () => {
        remove(this._uploading, xhr);
        if (xhr.status < 200 || xhr.status >= 300) {
          this._retryPartOrFail(upload, chunk, attempt, new Error("Non 2xx"), isRetryableStatus(xhr.status));
          return;
        }
        this._onPartProgress(chunk, chunk._blob.size);

        // NOTE This must be allowed by CORS.
        const etag = xhr.getResponseHeader("ETag");
        if (etag === null) {
          this._handleError(new Error("AwsS3/Multipart: Could not read the ETag header. This likely means CORS is not configured correctly on the S3 Bucket. See https://uppy.io/docs/aws-s3-multipart#S3-Bucket-Configuration for instructions."));
          return;
        }
        this._onPartComplete(upload, chunk, etag);
      });
      xhr.addEventListener("error", () => {
        remove(this._uploading, xhr);

        // A network error
        this._retryPartOrFail(upload, chunk, attempt, new Error("Unknown error"), true);
      });
      xhr.send(chunk._blob);
    }

    // Upload the parts one at a time; this is called when the upload is created and after each part is uploaded
    _uploadParts(upload) {
      if (this._stopped) {
        return;
      }
      const chunk = this._chunks.find(c => !c._done);
      if (chunk) {
        void this._uploadPart(upload, chunk, 0);
      } else {
        void this._completeUpload(upload);
      }
    }

    // Wait before a retry. Resolves with true after the delay, or early with false
    // when the upload is aborted.
    _waitForRetry(delay) {
      return new Promise(resolve => {
        this._cancelRetryWait = () => {
          resolve(false);
        };
        this._retryTimeout = setTimeout(() => {
          resolve(true);
        }, delay);
      });
    }
  }

  class DetailedError extends Error {
    originalRequest;
    _originalResponse;
    _causingError;
    constructor(message, causingErr, req, res) {
      super(message);
      this.originalRequest = req;
      this._originalResponse = res;
      this._causingError = causingErr;
      if (causingErr != null) {
        message += `, caused by ${causingErr.toString()}`;
      }
      if (req != null) {
        const requestId = req._getHeader('X-Request-ID') || 'n/a';
        const method = req._getMethod();
        const url = req._getURL();
        const status = res ? res._getStatus() : 'n/a';
        const body = res ? res._getBody() || '' : 'n/a';
        message += `, originated from request (method: ${method}, url: ${url}, response code: ${status}, response text: ${body}, request id: ${requestId})`;
      }
      this.message = message;
    }
  }

  function log(msg) {
    return;
  }

  class NoopUrlStorage {
    _findAllUploads() {
      return Promise.resolve([]);
    }
    _findUploadsByFingerprint(_fingerprint) {
      return Promise.resolve([]);
    }
    _removeUpload(_urlStorageKey) {
      return Promise.resolve();
    }
    _addUpload(_urlStorageKey, _upload) {
      return Promise.resolve(undefined);
    }
  }

  // Replaces the js-base64 package in tus-js-client, which uses it only as
  // `Base64.encode(value)` to encode the upload metadata.

  // Encode a string as base64, using UTF-8 like js-base64
  const encode = value => {
    let binary = "";
    for (const byte of new TextEncoder().encode(value)) {
      binary += String.fromCodePoint(byte);
    }
    return btoa(binary);
  };
  const Base64 = {
    encode
  };

  // Replaces the url-parse package in tus-js-client, which uses it only as
  // `new URL(link, origin)`: it resolves the Location header of a response against
  // the upload endpoint. The native URL is smaller, but doesn't accept a relative
  // base, and the endpoint is a relative URL (reverse("tus_upload")), so the base is
  // resolved against the page first.
  class UrlParse extends URL {
    constructor(url, base) {
      super(url, new URL(base, document.baseURI));
    }
  }

  const PROTOCOL_TUS_V1 = 'tus-v1';
  const PROTOCOL_IETF_DRAFT_03 = 'ietf-draft-03';
  const PROTOCOL_IETF_DRAFT_05 = 'ietf-draft-05';

  /**
   * ReactNativeFile describes the structure that is returned from the
   * Expo image picker (see https://docs.expo.dev/versions/latest/sdk/imagepicker/)
   * TODO: Should these properties be fileName and fileSize instead?
   * TODO: What about other file pickers without Expo?
   * TODO: Should this be renamed to Expo?
   * TODO: Only size is relevant for us. Not the rest.
   */

  /**
   * PathReference is a reference to a file on disk. Currently, it's only supported
   * in Node.js. It can be supplied as a normal object or as an instance of `fs.ReadStream`,
   * which also statisfies this interface.
   *
   * Optionally, a start and/or end position can be defined to define a range of bytes from
   * the file that should be uploaded instead of the entire file. Both start and end are
   * inclusive and start counting at 0, similar to the options accepted by `fs.createReadStream`.
   */

  // TODO: Allow Web Streams' ReadableStream as well

  /**
   * Generate a UUID v4 based on random numbers. We intentioanlly use the less
   * secure Math.random function here since the more secure crypto.getRandomNumbers
   * is not available on all platforms.
   * This is not a problem for us since we use the UUID only for generating a
   * request ID, so we can correlate server logs to client errors.
   *
   * This function is taken from following site:
   * https://stackoverflow.com/questions/105034/create-guid-uuid-in-javascript
   *
   * @return {string} The generate UUID
   */
  function uuid() {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
      const r = Math.random() * 16 | 0;
      const v = c === 'x' ? r : r & 0x3 | 0x8;
      return v.toString(16);
    });
  }

  const defaultOptions$1 = {
    _endpoint: undefined,
    _uploadUrl: undefined,
    _metadata: {},
    _metadataForPartialUploads: {},
    fingerprint: undefined,
    _uploadSize: undefined,
    _onProgress: undefined,
    _onChunkComplete: undefined,
    _onSuccess: undefined,
    _onError: undefined,
    _onUploadUrlAvailable: undefined,
    _overridePatchMethod: false,
    _headers: {},
    _addRequestId: false,
    _onBeforeRequest: undefined,
    _onAfterResponse: undefined,
    _onShouldRetry: defaultOnShouldRetry,
    _chunkSize: Number.POSITIVE_INFINITY,
    _retryDelays: [0, 1000, 3000, 5000],
    _parallelUploads: 1,
    _parallelUploadBoundaries: undefined,
    _storeFingerprintForResuming: true,
    _removeFingerprintOnSuccess: false,
    _uploadLengthDeferred: false,
    _uploadDataDuringCreation: false,
    urlStorage: undefined,
    fileReader: undefined,
    httpStack: undefined,
    _protocol: PROTOCOL_TUS_V1
  };
  class BaseUpload {
    _options;

    // The underlying File/Blob object
    _file;

    // The URL against which the file will be uploaded
    _url = null;

    // The underlying request object for the current PATCH request
    _req;

    // The fingerpinrt for the current file (set after start())
    _fingerprint = null;

    // The key that the URL storage returned when saving an URL with a fingerprint,
    _urlStorageKey;

    // The offset used in the current PATCH request
    _offset = 0;

    // True if the current PATCH request has been aborted
    _aborted = false;

    // The file's size in bytes
    _size = null;

    // The Source object which will wrap around the given file and provides us
    // with a unified interface for getting its size and slice chunks from its
    // content allowing us to easily handle Files, Blobs, Buffers and Streams.
    _source;

    // The current count of attempts which have been made. Zero indicates none.
    _retryAttempt = 0;

    // The timeout's ID which is used to delay the next retry
    _retryTimeout;

    // The offset of the remote upload before the latest attempt was started.
    _offsetBeforeRetry = 0;

    // An array of BaseUpload instances which are used for uploading the different
    // parts, if the parallelUploads option is used.
    _parallelUploads;

    // An array of upload URLs which are used for uploading the different
    // parts, if the parallelUploads option is used.
    _parallelUploadUrls;

    // True if the remote upload resource's length is deferred (either taken from
    // upload options or HEAD response)
    _uploadLengthDeferred;
    constructor(file, options) {
      // Warn about removed options from previous versions
      if ('resume' in options) {
        console.log('tus: The `resume` option has been removed in tus-js-client v2. Please use the URL storage API instead.');
      }

      // The default options will already be added from the wrapper classes.
      this._options = options;

      // Cast chunkSize to integer
      // TODO: Remove this cast
      this._options._chunkSize = Number(this._options._chunkSize);
      this._uploadLengthDeferred = this._options._uploadLengthDeferred;
      this._file = file;
    }
    async _findPreviousUploads() {
      const fingerprint = await this._options._fingerprint(this._file, this._options);
      if (!fingerprint) {
        throw new Error('tus: unable to calculate fingerprint for this input file');
      }
      return await this._options._urlStorage._findUploadsByFingerprint(fingerprint);
    }
    _resumeFromPreviousUpload(previousUpload) {
      this._url = previousUpload.uploadUrl || null;
      this._parallelUploadUrls = previousUpload.parallelUploadUrls;
      this._urlStorageKey = previousUpload.urlStorageKey;
    }
    _start() {
      if (!this._file) {
        this._emitError(new Error('tus: no file or stream to upload provided'));
        return;
      }
      if (![PROTOCOL_TUS_V1, PROTOCOL_IETF_DRAFT_03, PROTOCOL_IETF_DRAFT_05].includes(this._options._protocol)) {
        this._emitError(new Error(`tus: unsupported protocol ${this._options._protocol}`));
        return;
      }
      if (!this._options._endpoint && !this._options._uploadUrl && !this._url) {
        this._emitError(new Error('tus: neither an endpoint or an upload URL is provided'));
        return;
      }
      const {
        _retryDelays: retryDelays
      } = this._options;
      if (retryDelays != null && Object.prototype.toString.call(retryDelays) !== '[object Array]') {
        this._emitError(new Error('tus: the `retryDelays` option must either be an array or null'));
        return;
      }
      if (this._options._parallelUploads > 1) {
        // Test which options are incompatible with parallel uploads.
        if (this._options._uploadUrl != null) {
          this._emitError(new Error('tus: cannot use the `uploadUrl` option when parallelUploads is enabled'));
          return;
        }
        if (this._options._uploadSize != null) {
          this._emitError(new Error('tus: cannot use the `uploadSize` option when parallelUploads is enabled'));
          return;
        }
        if (this._uploadLengthDeferred) {
          this._emitError(new Error('tus: cannot use the `uploadLengthDeferred` option when parallelUploads is enabled'));
          return;
        }
      }
      if (this._options._parallelUploadBoundaries) {
        if (this._options._parallelUploads <= 1) {
          this._emitError(new Error('tus: cannot use the `parallelUploadBoundaries` option when `parallelUploads` is disabled'));
          return;
        }
        if (this._options._parallelUploads !== this._options._parallelUploadBoundaries.length) {
          this._emitError(new Error('tus: the `parallelUploadBoundaries` must have the same length as the value of `parallelUploads`'));
          return;
        }
      }

      // Note: `start` does not return a Promise or await the preparation on purpose.
      // Its supposed to return immediately and start the upload in the background.
      this._prepareAndStartUpload().catch(err => {
        if (!(err instanceof Error)) {
          throw new Error(`tus: value thrown that is not an error: ${err}`);
        }

        // Errors from the actual upload requests will bubble up to here, where
        // we then consider retrying them. Other functions should not call _emitError on their own.
        this._retryOrEmitError(err);
      });
    }
    async _prepareAndStartUpload() {
      this._fingerprint = await this._options._fingerprint(this._file, this._options);
      if (this._fingerprint == null) ; else {
        log(`Calculated fingerprint: ${this._fingerprint}`);
      }
      if (this._source == null) {
        this._source = await this._options._fileReader._openFile(this._file, this._options._chunkSize);
      }

      // First, we look at the uploadLengthDeferred option.
      // Next, we check if the caller has supplied a manual upload size.
      // Finally, we try to use the calculated size from the source object.
      if (this._uploadLengthDeferred) {
        this._size = null;
      } else if (this._options._uploadSize != null) {
        this._size = Number(this._options._uploadSize);
        if (Number.isNaN(this._size)) {
          throw new Error('tus: cannot convert `uploadSize` option into a number');
        }
      } else {
        this._size = this._source._size;
        if (this._size == null) {
          throw new Error("tus: cannot automatically derive upload's size from input. Specify it manually using the `uploadSize` option or use the `uploadLengthDeferred` option");
        }
      }

      // If the upload was configured to use multiple requests or if we resume from
      // an upload which used multiple requests, we start a parallel upload.
      if (this._options._parallelUploads > 1 || this._parallelUploadUrls != null) {
        await this._startParallelUpload();
      } else {
        await this._startSingleUpload();
      }
    }

    /**
     * Initiate the uploading procedure for a parallelized upload, where one file is split into
     * multiple request which are run in parallel.
     *
     * @api private
     */
    async _startParallelUpload() {
      const totalSize = this._size;
      let totalProgress = 0;
      this._parallelUploads = [];
      const partCount = this._parallelUploadUrls != null ? this._parallelUploadUrls.length : this._options._parallelUploads;
      if (this._size == null) {
        throw new Error('tus: Expected _size to be set');
      }

      // The input file will be split into multiple slices which are uploaded in separate
      // requests. Here we get the start and end position for the slices.
      const partsBoundaries = this._options._parallelUploadBoundaries ?? splitSizeIntoParts(this._size, partCount);

      // Attach URLs from previous uploads, if available.
      const parts = partsBoundaries.map((part, index) => ({
        ...part,
        uploadUrl: this._parallelUploadUrls?.[index] || null
      }));

      // Create an empty list for storing the upload URLs
      this._parallelUploadUrls = new Array(parts.length);

      // Generate a promise for each slice that will be resolve if the respective
      // upload is completed.
      const uploads = parts.map(async (part, index) => {
        let lastPartProgress = 0;

        // @ts-expect-error We know that `_source` is not null here.
        const {
          _value: value
        } = await this._source._slice(part._start, part._end);
        return new Promise((resolve, reject) => {
          // Merge with the user supplied options but overwrite some values.
          const options = {
            ...this._options,
            // If available, the partial upload should be resumed from a previous URL.
            _uploadUrl: part.uploadUrl || null,
            // We take manually care of resuming for partial uploads, so they should
            // not be stored in the URL storage.
            _storeFingerprintForResuming: false,
            _removeFingerprintOnSuccess: false,
            // Reset the parallelUploads option to not cause recursion.
            _parallelUploads: 1,
            // Reset this option as we are not doing a parallel upload.
            _parallelUploadBoundaries: null,
            _metadata: this._options._metadataForPartialUploads,
            // Add the header to indicate the this is a partial upload.
            _headers: {
              ...this._options._headers,
              'Upload-Concat': 'partial'
            },
            // Reject or resolve the promise if the upload errors or completes.
            _onSuccess: resolve,
            _onError: reject,
            // Based in the progress for this partial upload, calculate the progress
            // for the entire final upload.
            _onProgress: newPartProgress => {
              totalProgress = totalProgress - lastPartProgress + newPartProgress;
              lastPartProgress = newPartProgress;
              if (totalSize == null) {
                throw new Error('tus: Expected totalSize to be set');
              }
              this._emitProgress(totalProgress, totalSize);
            },
            // Wait until every partial upload has an upload URL, so we can add
            // them to the URL storage.
            _onUploadUrlAvailable: async () => {
              // @ts-expect-error We know that _parallelUploadUrls is defined
              this._parallelUploadUrls[index] = upload._url;
              // Test if all uploads have received an URL
              // @ts-expect-error We know that _parallelUploadUrls is defined
              if (this._parallelUploadUrls.filter(u => Boolean(u)).length === parts.length) {
                await this._saveUploadInUrlStorage();
              }
            }
          };
          if (value == null) {
            reject(new Error('tus: no value returned while slicing file for parallel uploads'));
            return;
          }

          // @ts-expect-error `value` is unknown and not an UploadInput
          const upload = new BaseUpload(value, options);
          upload._start();

          // Store the upload in an array, so we can later abort them if necessary.
          // @ts-expect-error We know that _parallelUploadUrls is defined
          this._parallelUploads.push(upload);
        });
      });

      // Wait until all partial uploads are finished and we can send the POST request for
      // creating the final upload.
      await Promise.all(uploads);
      if (this._options._endpoint == null) {
        throw new Error('tus: Expected options.endpoint to be set');
      }
      const req = this._openRequest('POST', this._options._endpoint);
      req._setHeader('Upload-Concat', `final;${this._parallelUploadUrls.join(' ')}`);

      // Add metadata if values have been added
      const metadata = encodeMetadata(this._options._metadata);
      if (metadata !== '') {
        req._setHeader('Upload-Metadata', metadata);
      }
      let res;
      try {
        res = await this._sendRequest(req);
      } catch (err) {
        if (!(err instanceof Error)) {
          throw new Error(`tus: value thrown that is not an error: ${err}`);
        }
        throw new DetailedError('tus: failed to concatenate parallel uploads', err, req, undefined);
      }
      if (!inStatusCategory(res._getStatus(), 200)) {
        throw new DetailedError('tus: unexpected response while creating upload', undefined, req, res);
      }
      const location = res._getHeader('Location');
      if (location == null) {
        throw new DetailedError('tus: invalid or missing Location header', undefined, req, res);
      }
      if (this._options._endpoint == null) {
        throw new Error('tus: Expeced endpoint to be defined.');
      }
      this._url = resolveUrl(this._options._endpoint, location);
      log(`Created upload at ${this._url}`);
      await this._emitSuccess(res);
    }

    /**
     * Initiate the uploading procedure for a non-parallel upload. Here the entire file is
     * uploaded in a sequential matter.
     *
     * @api private
     */
    async _startSingleUpload() {
      // Reset the aborted flag when the upload is started or else the
      // _performUpload will stop before sending a request if the upload has been
      // aborted previously.
      this._aborted = false;

      // The upload had been started previously and we should reuse this URL.
      if (this._url != null) {
        log(`Resuming upload from previous URL: ${this._url}`);
        return await this._resumeUpload();
      }

      // A URL has manually been specified, so we try to resume
      if (this._options._uploadUrl != null) {
        log(`Resuming upload from provided URL: ${this._options._uploadUrl}`);
        this._url = this._options._uploadUrl;
        return await this._resumeUpload();
      }
      return await this._createUpload();
    }

    /**
     * Abort any running request and stop the current upload. After abort is called, no event
     * handler will be invoked anymore. You can use the `start` method to resume the upload
     * again.
     * If `shouldTerminate` is true, the `terminate` function will be called to remove the
     * current upload from the server.
     *
     * @param {boolean} shouldTerminate True if the upload should be deleted from the server.
     * @return {Promise} The Promise will be resolved/rejected when the requests finish.
     */
    async _abort(shouldTerminate = false) {
      // Set the aborted flag before any `await`s, so no new requests are started.
      this._aborted = true;

      // Stop any parallel partial uploads, that have been started in _startParallelUploads.
      if (this._parallelUploads != null) {
        for (const upload of this._parallelUploads) {
          await upload._abort(shouldTerminate);
        }
      }

      // Stop any current running request.
      if (this._req != null) {
        await this._req._abort();
        // Note: We do not close the file source here, so the user can resume in the future.
      }

      // Stop any timeout used for initiating a retry.
      if (this._retryTimeout != null) {
        clearTimeout(this._retryTimeout);
        this._retryTimeout = undefined;
      }
      if (shouldTerminate && this._url != null) {
        await terminate(this._url, this._options);
        // Remove entry from the URL storage since the upload URL is no longer valid.
        await this._removeFromUrlStorage();
      }
    }
    _emitError(err) {
      // Do not emit errors, e.g. from aborted HTTP requests, if the upload has been stopped.
      if (this._aborted) return;
      if (typeof this._options._onError === 'function') {
        this._options._onError(err);
      } else {
        throw err;
      }
    }
    _retryOrEmitError(err) {
      // Do not retry if explicitly aborted
      if (this._aborted) return;

      // Check if we should retry, when enabled, before sending the error to the user.
      if (this._options._retryDelays != null) {
        // We will reset the attempt counter if
        // - we were already able to connect to the server (offset != null) and
        // - we were able to upload a small chunk of data to the server
        const shouldResetDelays = this._offset != null && this._offset > this._offsetBeforeRetry;
        if (shouldResetDelays) {
          this._retryAttempt = 0;
        }
        if (shouldRetry(err, this._retryAttempt, this._options)) {
          const delay = this._options._retryDelays[this._retryAttempt++];
          this._offsetBeforeRetry = this._offset;
          this._retryTimeout = setTimeout(() => {
            this._start();
          }, delay);
          return;
        }
      }

      // If we are not retrying, emit the error to the user.
      this._emitError(err);
    }

    /**
     * Publishes notification if the upload has been successfully completed.
     *
     * @param {object} lastResponse Last HTTP response.
     * @api private
     */
    async _emitSuccess(lastResponse) {
      if (this._options._removeFingerprintOnSuccess) {
        // Remove stored fingerprint and corresponding endpoint. This causes
        // new uploads of the same file to be treated as a different file.
        await this._removeFromUrlStorage();
      }
      if (typeof this._options._onSuccess === 'function') {
        this._options._onSuccess({
          _lastResponse: lastResponse
        });
      }
    }

    /**
     * Publishes notification when data has been sent to the server. This
     * data may not have been accepted by the server yet.
     *
     * @param {number} bytesSent  Number of bytes sent to the server.
     * @param {number|null} bytesTotal Total number of bytes to be sent to the server.
     * @api private
     */
    _emitProgress(bytesSent, bytesTotal) {
      if (typeof this._options._onProgress === 'function') {
        this._options._onProgress(bytesSent, bytesTotal);
      }
    }

    /**
     * Publishes notification when a chunk of data has been sent to the server
     * and accepted by the server.
     * @param {number} chunkSize  Size of the chunk that was accepted by the server.
     * @param {number} bytesAccepted Total number of bytes that have been
     *                                accepted by the server.
     * @param {number|null} bytesTotal Total number of bytes to be sent to the server.
     * @api private
     */
    _emitChunkComplete(chunkSize, bytesAccepted, bytesTotal) {
      if (typeof this._options._onChunkComplete === 'function') {
        this._options._onChunkComplete(chunkSize, bytesAccepted, bytesTotal);
      }
    }

    /**
     * Create a new upload using the creation extension by sending a POST
     * request to the endpoint. After successful creation the file will be
     * uploaded
     *
     * @api private
     */
    async _createUpload() {
      if (!this._options._endpoint) {
        throw new Error('tus: unable to create upload because no endpoint is provided');
      }
      const req = this._openRequest('POST', this._options._endpoint);
      if (this._uploadLengthDeferred) {
        req._setHeader('Upload-Defer-Length', '1');
      } else {
        if (this._size == null) {
          throw new Error('tus: expected _size to be set');
        }
        req._setHeader('Upload-Length', `${this._size}`);
      }

      // Add metadata if values have been added
      const metadata = encodeMetadata(this._options._metadata);
      if (metadata !== '') {
        req._setHeader('Upload-Metadata', metadata);
      }
      let res;
      try {
        if (this._options._uploadDataDuringCreation && !this._uploadLengthDeferred) {
          this._offset = 0;
          res = await this._addChunkToRequest(req);
        } else {
          if (this._options._protocol === PROTOCOL_IETF_DRAFT_03 || this._options._protocol === PROTOCOL_IETF_DRAFT_05) {
            req._setHeader('Upload-Complete', '?0');
          }
          res = await this._sendRequest(req);
        }
      } catch (err) {
        if (!(err instanceof Error)) {
          throw new Error(`tus: value thrown that is not an error: ${err}`);
        }
        throw new DetailedError('tus: failed to create upload', err, req, undefined);
      }
      if (!inStatusCategory(res._getStatus(), 200)) {
        throw new DetailedError('tus: unexpected response while creating upload', undefined, req, res);
      }
      const location = res._getHeader('Location');
      if (location == null) {
        throw new DetailedError('tus: invalid or missing Location header', undefined, req, res);
      }
      if (this._options._endpoint == null) {
        throw new Error('tus: Expected options.endpoint to be set');
      }
      this._url = resolveUrl(this._options._endpoint, location);
      log(`Created upload at ${this._url}`);
      if (typeof this._options._onUploadUrlAvailable === 'function') {
        await this._options._onUploadUrlAvailable();
      }
      if (this._size === 0) {
        // Nothing to upload and file was successfully created
        await this._emitSuccess(res);
        if (this._source) this._source._close();
        return;
      }
      await this._saveUploadInUrlStorage();
      if (this._options._uploadDataDuringCreation) {
        await this._handleUploadResponse(req, res);
      } else {
        this._offset = 0;
        await this._performUpload();
      }
    }

    /**
     * Try to resume an existing upload. First a HEAD request will be sent
     * to retrieve the offset. If the request fails a new upload will be
     * created. In the case of a successful response the file will be uploaded.
     *
     * @api private
     */
    async _resumeUpload() {
      if (this._url == null) {
        throw new Error('tus: Expected url to be set');
      }
      const req = this._openRequest('HEAD', this._url);
      let res;
      try {
        res = await this._sendRequest(req);
      } catch (err) {
        if (!(err instanceof Error)) {
          throw new Error(`tus: value thrown that is not an error: ${err}`);
        }
        throw new DetailedError('tus: failed to resume upload', err, req, undefined);
      }
      const status = res._getStatus();
      if (!inStatusCategory(status, 200)) {
        // If the upload is locked (indicated by the 423 Locked status code), we
        // emit an error instead of directly starting a new upload. This way the
        // retry logic can catch the error and will retry the upload. An upload
        // is usually locked for a short period of time and will be available
        // afterwards.
        if (status === 423) {
          throw new DetailedError('tus: upload is currently locked; retry later', undefined, req, res);
        }
        if (inStatusCategory(status, 400)) {
          // Remove stored fingerprint and corresponding endpoint,
          // on client errors since the file can not be found
          await this._removeFromUrlStorage();
        }
        if (!this._options._endpoint) {
          // Don't attempt to create a new upload if no endpoint is provided.
          throw new DetailedError('tus: unable to resume upload (new upload cannot be created without an endpoint)', undefined, req, res);
        }

        // Try to create a new upload
        this._url = null;
        await this._createUpload();
      }
      const offsetStr = res._getHeader('Upload-Offset');
      if (offsetStr === undefined) {
        throw new DetailedError('tus: missing Upload-Offset header', undefined, req, res);
      }
      const offset = Number.parseInt(offsetStr, 10);
      if (Number.isNaN(offset)) {
        throw new DetailedError('tus: invalid Upload-Offset header', undefined, req, res);
      }
      const deferLength = res._getHeader('Upload-Defer-Length');
      this._uploadLengthDeferred = deferLength === '1';

      // @ts-expect-error parseInt also handles undefined as we want it to
      const length = Number.parseInt(res._getHeader('Upload-Length'), 10);
      if (Number.isNaN(length) && !this._uploadLengthDeferred && this._options._protocol === PROTOCOL_TUS_V1) {
        throw new DetailedError('tus: invalid or missing length value', undefined, req, res);
      }
      if (typeof this._options._onUploadUrlAvailable === 'function') {
        await this._options._onUploadUrlAvailable();
      }
      await this._saveUploadInUrlStorage();

      // Upload has already been completed and we do not need to send additional
      // data to the server
      if (offset === length) {
        this._emitProgress(length, length);
        await this._emitSuccess(res);
        return;
      }
      this._offset = offset;
      await this._performUpload();
    }

    /**
     * Start uploading the file using PATCH requests. The file will be divided
     * into chunks as specified in the chunkSize option. During the upload
     * the onProgress event handler may be invoked multiple times.
     *
     * @api private
     */
    async _performUpload() {
      // If the upload has been aborted, we will not send the next PATCH request.
      // This is important if the abort method was called during a callback, such
      // as onChunkComplete or onProgress.
      if (this._aborted) {
        return;
      }
      let req;
      if (this._url == null) {
        throw new Error('tus: Expected url to be set');
      }
      // Some browser and servers may not support the PATCH method. For those
      // cases, you can tell tus-js-client to use a POST request with the
      // X-HTTP-Method-Override header for simulating a PATCH request.
      if (this._options._overridePatchMethod) {
        req = this._openRequest('POST', this._url);
        req._setHeader('X-HTTP-Method-Override', 'PATCH');
      } else {
        req = this._openRequest('PATCH', this._url);
      }
      req._setHeader('Upload-Offset', `${this._offset}`);
      let res;
      try {
        res = await this._addChunkToRequest(req);
      } catch (err) {
        // Don't emit an error if the upload was aborted manually
        if (this._aborted) {
          return;
        }
        if (!(err instanceof Error)) {
          throw new Error(`tus: value thrown that is not an error: ${err}`);
        }
        throw new DetailedError(`tus: failed to upload chunk at offset ${this._offset}`, err, req, undefined);
      }
      if (!inStatusCategory(res._getStatus(), 200)) {
        throw new DetailedError('tus: unexpected response while uploading chunk', undefined, req, res);
      }
      await this._handleUploadResponse(req, res);
    }

    /**
     * _addChunktoRequest reads a chunk from the source and sends it using the
     * supplied request object. It will not handle the response.
     *
     * @api private
     */
    async _addChunkToRequest(req) {
      const start = this._offset;
      let end = this._offset + this._options._chunkSize;
      req._setProgressHandler(bytesSent => {
        this._emitProgress(start + bytesSent, this._size);
      });
      if (this._options._protocol === PROTOCOL_TUS_V1) {
        req._setHeader('Content-Type', 'application/offset+octet-stream');
      } else if (this._options._protocol === PROTOCOL_IETF_DRAFT_05) {
        req._setHeader('Content-Type', 'application/partial-upload');
      }

      // The specified chunkSize may be Infinity or the calcluated end position
      // may exceed the file's size. In both cases, we limit the end position to
      // the input's total size for simpler calculations and correctness.
      if (
      // @ts-expect-error _size is set here
      (end === Number.POSITIVE_INFINITY || end > this._size) && !this._uploadLengthDeferred) {
        // @ts-expect-error _size is set here
        end = this._size;
      }

      // TODO: What happens if abort is called during slice?
      // @ts-expect-error _source is set here
      const {
        _value: value,
        _size: size,
        _done: done
      } = await this._source._slice(start, end);
      const sizeOfValue = size ?? 0;

      // If the upload length is deferred, the upload size was not specified during
      // upload creation. So, if the file reader is done reading, we know the total
      // upload size and can tell the tus server.
      if (this._uploadLengthDeferred && done) {
        this._size = this._offset + sizeOfValue;
        req._setHeader('Upload-Length', `${this._size}`);
        this._uploadLengthDeferred = false;
      }

      // The specified uploadSize might not match the actual amount of data that a source
      // provides. In these cases, we cannot successfully complete the upload, so we
      // rather error out and let the user know. If not, tus-js-client will be stuck
      // in a loop of repeating empty PATCH requests.
      // See https://community.transloadit.com/t/how-to-abort-hanging-companion-uploads/16488/13
      const newSize = this._offset + sizeOfValue;
      if (!this._uploadLengthDeferred && done && newSize !== this._size) {
        throw new Error(`upload was configured with a size of ${this._size} bytes, but the source is done after ${newSize} bytes`);
      }
      if (value == null) {
        return await this._sendRequest(req);
      }
      if (this._options._protocol === PROTOCOL_IETF_DRAFT_03 || this._options._protocol === PROTOCOL_IETF_DRAFT_05) {
        req._setHeader('Upload-Complete', done ? '?1' : '?0');
      }
      this._emitProgress(this._offset, this._size);
      return await this._sendRequest(req, value);
    }

    /**
     * _handleUploadResponse is used by requests that haven been sent using _addChunkToRequest
     * and already have received a response.
     *
     * @api private
     */
    async _handleUploadResponse(req, res) {
      // TODO: || '' is not very good.
      const offset = Number.parseInt(res._getHeader('Upload-Offset') || '', 10);
      if (Number.isNaN(offset)) {
        throw new DetailedError('tus: invalid or missing offset value', undefined, req, res);
      }
      this._emitProgress(offset, this._size);
      this._emitChunkComplete(offset - this._offset, offset, this._size);
      this._offset = offset;
      if (offset === this._size) {
        // Yay, finally done :)
        await this._emitSuccess(res);
        if (this._source) this._source._close();
        return;
      }
      await this._performUpload();
    }

    /**
     * Create a new HTTP request object with the given method and URL.
     *
     * @api private
     */
    _openRequest(method, url) {
      const req = openRequest(method, url, this._options);
      this._req = req;
      return req;
    }

    /**
     * Remove the entry in the URL storage, if it has been saved before.
     *
     * @api private
     */
    async _removeFromUrlStorage() {
      if (!this._urlStorageKey) return;
      await this._options._urlStorage._removeUpload(this._urlStorageKey);
      this._urlStorageKey = undefined;
    }

    /**
     * Add the upload URL to the URL storage, if possible.
     *
     * @api private
     */
    async _saveUploadInUrlStorage() {
      // We do not store the upload URL
      // - if it was disabled in the option, or
      // - if no fingerprint was calculated for the input (i.e. a stream), or
      // - if the URL is already stored (i.e. key is set alread).
      if (!this._options._storeFingerprintForResuming || !this._fingerprint || this._urlStorageKey != null) {
        return;
      }
      const storedUpload = {
        size: this._size,
        metadata: this._options._metadata,
        creationTime: new Date().toString(),
        urlStorageKey: this._fingerprint
      };
      if (this._parallelUploads) {
        // Save multiple URLs if the parallelUploads option is used ...
        storedUpload.parallelUploadUrls = this._parallelUploadUrls;
      } else {
        // ... otherwise we just save the one available URL.
        // @ts-expect-error We still have to figure out the null/undefined situation.
        storedUpload.uploadUrl = this._url;
      }
      const urlStorageKey = await this._options._urlStorage._addUpload(this._fingerprint, storedUpload);
      // TODO: Emit a waring if urlStorageKey is undefined. Should we even allow this?
      this._urlStorageKey = urlStorageKey;
    }

    /**
     * Send a request with the provided body.
     *
     * @api private
     */
    _sendRequest(req, body) {
      return sendRequest(req, body, this._options);
    }
  }
  function encodeMetadata(metadata) {
    return Object.entries(metadata).map(([key, value]) => `${key} ${Base64.encode(String(value))}`).join(',');
  }

  /**
   * Checks whether a given status is in the range of the expected category.
   * For example, only a status between 200 and 299 will satisfy the category 200.
   *
   * @api private
   */
  function inStatusCategory(status, category) {
    return status >= category && status < category + 100;
  }

  /**
   * Create a new HTTP request with the specified method and URL.
   * The necessary headers that are included in every request
   * will be added, including the request ID.
   *
   * @api private
   */
  function openRequest(method, url, options) {
    const req = options._httpStack._createRequest(method, url);
    if (options._protocol === PROTOCOL_IETF_DRAFT_03) {
      req._setHeader('Upload-Draft-Interop-Version', '5');
    } else if (options._protocol === PROTOCOL_IETF_DRAFT_05) {
      req._setHeader('Upload-Draft-Interop-Version', '6');
    } else {
      req._setHeader('Tus-Resumable', '1.0.0');
    }
    const headers = options._headers || {};
    for (const [name, value] of Object.entries(headers)) {
      req._setHeader(name, value);
    }
    if (options._addRequestId) {
      const requestId = uuid();
      req._setHeader('X-Request-ID', requestId);
    }
    return req;
  }

  /**
   * Send a request with the provided body while invoking the onBeforeRequest
   * and onAfterResponse callbacks.
   *
   * @api private
   */
  async function sendRequest(req, body, options) {
    if (typeof options._onBeforeRequest === 'function') {
      await options._onBeforeRequest(req);
    }
    const res = await req._send(body);
    if (typeof options._onAfterResponse === 'function') {
      await options._onAfterResponse(req, res);
    }
    return res;
  }

  /**
   * Checks whether the browser running this code has internet access.
   * This function will always return true in the node.js environment
   * TODO: Move this into a browser-specific location.
   *
   * @api private
   */
  function isOnline() {
    let online = true;
    // Note: We don't reference `window` here because the navigator object also exists
    // in a Web Worker's context.
    // -disable-next-line no-undef
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      online = false;
    }
    return online;
  }

  /**
   * Checks whether or not it is ok to retry a request.
   * @param {Error|DetailedError} err the error returned from the last request
   * @param {number} retryAttempt the number of times the request has already been retried
   * @param {object} options tus Upload options
   *
   * @api private
   */
  function shouldRetry(err, retryAttempt, options) {
    // We only attempt a retry if
    // - retryDelays option is set
    // - we didn't exceed the maxium number of retries, yet, and
    // - this error was caused by a request or it's response and
    // - the error is server error (i.e. not a status 4xx except a 409 or 423) or
    // a onShouldRetry is specified and returns true
    // - the browser does not indicate that we are offline
    const isNetworkError = 'originalRequest' in err && err.originalRequest != null;
    if (options._retryDelays == null || retryAttempt >= options._retryDelays.length || !isNetworkError) {
      return false;
    }
    if (options && typeof options._onShouldRetry === 'function') {
      return options._onShouldRetry(err, retryAttempt, options);
    }
    return defaultOnShouldRetry(err);
  }

  /**
   * determines if the request should be retried. Will only retry if not a status 4xx except a 409 or 423
   * @param {DetailedError} err
   * @returns {boolean}
   */
  function defaultOnShouldRetry(err) {
    const status = err._originalResponse ? err._originalResponse._getStatus() : 0;
    return (!inStatusCategory(status, 400) || status === 409 || status === 423) && isOnline();
  }

  /**
   * Resolve a relative link given the origin as source. For example,
   * if a HTTP request to http://example.com/files/ returns a Location
   * header with the value /upload/abc, the resolved URL will be:
   * http://example.com/upload/abc
   */
  function resolveUrl(origin, link) {
    return new UrlParse(link, origin).toString();
  }
  /**
   * Calculate the start and end positions for the parts if an upload
   * is split into multiple parallel requests.
   *
   * @param {number} totalSize The byte size of the upload, which will be split.
   * @param {number} partCount The number in how many parts the upload will be split.
   * @return {Part[]}
   * @api private
   */
  function splitSizeIntoParts(totalSize, partCount) {
    const partSize = Math.floor(totalSize / partCount);
    const parts = [];
    for (let i = 0; i < partCount; i++) {
      parts.push({
        _start: partSize * i,
        _end: partSize * (i + 1)
      });
    }
    parts[partCount - 1]._end = totalSize;
    return parts;
  }
  function wait(delay) {
    return new Promise(resolve => {
      setTimeout(resolve, delay);
    });
  }

  /**
   * Use the Termination extension to delete an upload from the server by sending a DELETE
   * request to the specified upload URL. This is only possible if the server supports the
   * Termination extension. If the `options.retryDelays` property is set, the method will
   * also retry if an error ocurrs.
   *
   * @param {String} url The upload's URL which will be terminated.
   * @param {object} options Optional options for influencing HTTP requests.
   * @return {Promise} The Promise will be resolved/rejected when the requests finish.
   */
  async function terminate(url, options) {
    const req = openRequest('DELETE', url, options);
    try {
      const res = await sendRequest(req, undefined, options);
      // A 204 response indicates a successfull request
      if (res._getStatus() === 204) {
        return;
      }
      throw new DetailedError('tus: unexpected response while terminating upload', undefined, req, res);
    } catch (err) {
      if (!(err instanceof Error)) {
        throw new Error(`tus: value thrown that is not an error: ${err}`);
      }
      const detailedErr = err instanceof DetailedError ? err : new DetailedError('tus: failed to terminate upload', err, req);
      if (!shouldRetry(detailedErr, 0, options)) {
        throw detailedErr;
      }

      // Instead of keeping track of the retry attempts, we remove the first element from the delays
      // array. If the array is empty, all retry attempts are used up and we will bubble up the error.
      // We recursively call the terminate function will removing elements from the retryDelays array.
      const delay = options._retryDelays[0];
      const remainingDelays = options._retryDelays.slice(1);
      const newOptions = {
        ...options,
        _retryDelays: remainingDelays
      };
      await wait(delay);
      await terminate(url, newOptions);
    }
  }

  /**
   * ArrayBufferViewFileSource implements FileSource for ArrayBufferView instances
   * (e.g. TypedArry or DataView).
   *
   * Note that the underlying ArrayBuffer should not change once passed to tus-js-client
   * or it will lead to weird behavior.
   */
  class ArrayBufferViewFileSource {
    _view;
    _size;
    constructor(view) {
      this._view = view;
      this._size = view.byteLength;
    }
    _slice(start, end) {
      const buffer = this._view.buffer;
      const startInBuffer = this._view.byteOffset + start;
      end = Math.min(end, this._size); // ensure end is finite and not greater than size
      const byteLength = end - start;

      // Use DataView instead of ArrayBuffer.slice to avoid copying the buffer.
      const value = new DataView(buffer, startInBuffer, byteLength);
      const size = value.byteLength;
      const done = end >= this._size;
      return Promise.resolve({
        _value: value,
        _size: size,
        _done: done
      });
    }
    _close() {
      // Nothing to do here since we don't need to release any resources.
    }
  }

  const isCordova = () => typeof window !== 'undefined' && ('PhoneGap' in window || 'Cordova' in window || 'cordova' in window);

  /**
   * readAsByteArray converts a File/Blob object to a Uint8Array.
   * This function is only used on the Apache Cordova platform.
   * See https://cordova.apache.org/docs/en/latest/reference/cordova-plugin-file/index.html#read-a-file
   */
  // TODO: Reconsider whether this is a sensible approach or whether we cause
  // high memory usage with `chunkSize` is unset.
  function readAsByteArray(chunk) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (!(reader.result instanceof ArrayBuffer)) {
          reject(new Error(`invalid result types for readAsArrayBuffer: ${typeof reader.result}`));
          return;
        }
        const value = new Uint8Array(reader.result);
        resolve(value);
      };
      reader.onerror = err => {
        reject(err);
      };
      reader.readAsArrayBuffer(chunk);
    });
  }

  /**
   * BlobFileSource implements FileSource for Blobs (and therefore also for File instances).
   */
  class BlobFileSource {
    _file;
    _size;
    constructor(file) {
      this._file = file;
      this._size = file.size;
    }
    async _slice(start, end) {
      // TODO: This looks fishy. We should test how this actually works in Cordova
      // and consider moving this into the lib/cordova/ directory.
      // In Apache Cordova applications, a File must be resolved using
      // FileReader instances, see
      // https://cordova.apache.org/docs/en/8.x/reference/cordova-plugin-file/index.html#read-a-file
      if (isCordova()) {
        const value = await readAsByteArray(this._file.slice(start, end));
        const size = value.length;
        const done = end >= this._size;
        return {
          _value: value,
          _size: size,
          _done: done
        };
      }
      const value = this._file.slice(start, end);
      const size = value.size;
      const done = end >= this._size;
      return {
        _value: value,
        _size: size,
        _done: done
      };
    }
    _close() {
      // Nothing to do here since we don't need to release any resources.
    }
  }

  function len(blobOrArray) {
    if (blobOrArray === undefined) return 0;
    if (blobOrArray instanceof Blob) return blobOrArray.size;
    return blobOrArray.length;
  }

  /*
    Typed arrays and blobs don't have a concat method.
    This function helps StreamSource accumulate data to reach chunkSize.
  */
  function concat(a, b) {
    if (a instanceof Blob && b instanceof Blob) {
      return new Blob([a, b], {
        type: a.type
      });
    }
    if (a instanceof Uint8Array && b instanceof Uint8Array) {
      const c = new Uint8Array(a.length + b.length);
      c.set(a);
      c.set(b, a.length);
      return c;
    }
    throw new Error('Unknown data type');
  }

  /**
   * WebStreamFileSource implements FileSource for Web Streams.
   */
  // TODO: Can we share code with NodeStreamFileSource?
  class WebStreamFileSource {
    _reader;
    _buffer;

    // _bufferOffset defines at which position the content of _buffer (if it is set)
    // is located in the view of the entire stream. It does not mean at which offset
    // the content in _buffer begins.
    _bufferOffset = 0;
    _done = false;

    // Setting the size to null indicates that we have no calculation available
    // for how much data this stream will emit requiring the user to specify
    // it manually (see the `uploadSize` option).
    _size = null;
    constructor(stream) {
      if (stream.locked) {
        throw new Error('Readable stream is already locked to reader. tus-js-client cannot obtain a new reader.');
      }
      this._reader = stream.getReader();
    }
    async _slice(start, end) {
      if (start < this._bufferOffset) {
        throw new Error("Requested data is before the reader's current offset");
      }
      return await this._readUntilEnoughDataOrDone(start, end);
    }
    async _readUntilEnoughDataOrDone(start, end) {
      const hasEnoughData = end <= this._bufferOffset + len(this._buffer);
      if (this._done || hasEnoughData) {
        const value = this._getDataFromBuffer(start, end);
        if (value === null) {
          return {
            _value: null,
            _size: null,
            _done: true
          };
        }
        const size = value instanceof Blob ? value.size : value.length;
        const done = this._done;
        return {
          _value: value,
          _size: size,
          _done: done
        };
      }
      const {
        value,
        done
      } = await this._reader.read();
      if (done) {
        this._done = true;
      } else {
        const chunkSize = len(value);

        // If all of the chunk occurs before 'start' then drop it and clear the buffer.
        // This greatly improves performance when reading from a stream we haven't started processing yet and 'start' is near the end of the file.
        // Rather than buffering all of the unused data in memory just to only read a chunk near the end, rather immidiately drop data which will never be read.
        if (this._bufferOffset + len(this._buffer) + chunkSize < start) {
          this._buffer = undefined;
          this._bufferOffset += chunkSize;
        } else if (this._buffer === undefined) {
          this._buffer = value;
        } else {
          this._buffer = concat(this._buffer, value);
        }
      }
      return await this._readUntilEnoughDataOrDone(start, end);
    }
    _getDataFromBuffer(start, end) {
      if (this._buffer === undefined) {
        throw new Error('cannot _getDataFromBuffer because _buffer is unset');
      }

      // Remove data from buffer before `start`.
      // Data might be reread from the buffer if an upload fails, so we can only
      // safely delete data when it comes *before* what is currently being read.
      if (start > this._bufferOffset) {
        this._buffer = this._buffer.slice(start - this._bufferOffset);
        this._bufferOffset = start;
      }
      // If the buffer is empty after removing old data, all data has been read.
      const hasAllDataBeenRead = len(this._buffer) === 0;
      if (this._done && hasAllDataBeenRead) {
        return null;
      }
      // We already removed data before `start`, so we just return the first
      // chunk from the buffer.
      return this._buffer.slice(0, end - start);
    }
    _close() {
      this._reader.cancel();
    }
  }

  /**
   * openFile provides FileSources for input types that have to be handled in all environments,
   * including Node.js and browsers.
   */
  function openFile(input, chunkSize) {
    // File is a subtype of Blob, so we only check for Blob here.
    // Note: We could turn Blobs into ArrayBuffers using `input.arrayBuffer()` and then
    // pass it to the ArrayBufferFileSource. However, in browsers, a File instance can
    // represent a file on disk. By keeping it a File instance and passing it to XHR/Fetch,
    // we can avoid reading the entire file into memory.
    if (input instanceof Blob) {
      return new BlobFileSource(input);
    }

    // ArrayBufferViews can be TypedArray (e.g. Uint8Array) or DataView instances.
    // Note that Node.js' Buffers are also Uint8Arrays.
    if (ArrayBuffer.isView(input)) {
      return new ArrayBufferViewFileSource(input);
    }

    // SharedArrayBuffer is not available in all browser context for security reasons.
    // Hence we check if the constructor exists at all.
    if (input instanceof ArrayBuffer || typeof SharedArrayBuffer !== 'undefined' && input instanceof SharedArrayBuffer) {
      const view = new DataView(input);
      return new ArrayBufferViewFileSource(view);
    }
    if (input instanceof ReadableStream) {
      chunkSize = Number(chunkSize);
      if (!Number.isFinite(chunkSize)) {
        throw new Error('cannot create source for stream without a finite value for the `chunkSize` option');
      }
      return new WebStreamFileSource(input);
    }
    return null;
  }
  const supportedTypes = ['File', 'Blob', 'ArrayBuffer', 'SharedArrayBuffer', 'ArrayBufferView', 'ReadableStream (Web Streams)'];

  function isReactNativePlatform() {
    return typeof navigator !== 'undefined' && typeof navigator.product === 'string' && navigator.product.toLowerCase() === 'reactnative';
  }
  function isReactNativeFile(input) {
    return input != null && typeof input === 'object' && 'uri' in input && typeof input.uri === 'string';
  }

  /**
   * uriToBlob resolves a URI to a Blob object. This is used for
   * React Native to retrieve a file (identified by a file://
   * URI) as a blob.
   */
  function uriToBlob(uri) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.responseType = 'blob';
      xhr.onload = () => {
        const blob = xhr.response;
        resolve(blob);
      };
      xhr.onerror = err => {
        reject(err);
      };
      xhr.open('GET', uri);
      xhr.send();
    });
  }

  class BrowserFileReader {
    async _openFile(input, chunkSize) {
      // In React Native, when user selects a file, instead of a File or Blob,
      // you usually get a file object {} with a uri property that contains
      // a local path to the file. We use XMLHttpRequest to fetch
      // the file blob, before uploading with tus.
      if (isReactNativeFile(input)) {
        if (!isReactNativePlatform()) {
          throw new Error('tus: file objects with `uri` property is only supported in React Native');
        }
        try {
          const blob = await uriToBlob(input._uri);
          return new BlobFileSource(blob);
        } catch (err) {
          throw new Error(`tus: cannot fetch \`file.uri\` as Blob, make sure the uri is correct and accessible. ${err}`);
        }
      }
      const fileSource = openFile(input, chunkSize);
      if (fileSource) return fileSource;
      throw new Error(`in this environment the source object may only be an instance of: ${supportedTypes.join(', ')}`);
    }
  }

  /**
   * Generate a fingerprint for a file which will be used the store the endpoint
   */
  function fingerprint(file, options) {
    if (isReactNativePlatform() && isReactNativeFile(file)) {
      return Promise.resolve(reactNativeFingerprint(file, options));
    }
    if (file instanceof Blob) {
      return Promise.resolve(
      //@ts-expect-error TODO: We have to check the input type here
      // This can be fixed by moving the fingerprint function to the FileReader class
      ['tus-br', file.name, file.type, file.size, file.lastModified, options._endpoint].join('-'));
    }
    return Promise.resolve(null);
  }
  function reactNativeFingerprint(file, options) {
    const exifHash = file._exif ? hashCode(JSON.stringify(file._exif)) : 'noexif';
    return ['tus-rn', file._name || 'noname', file._size || 'nosize', exifHash, options._endpoint].join('/');
  }
  function hashCode(str) {
    // from https://stackoverflow.com/a/8831937/151666
    let hash = 0;
    if (str.length === 0) {
      return hash;
    }
    for (let i = 0; i < str.length; i++) {
      const char = str.charCodeAt(i);
      hash = (hash << 5) - hash + char;
      hash &= hash; // Convert to 32bit integer
    }
    return hash;
  }

  let hasStorage = false;
  try {
    // Note: `window` is absent in a Web Worker and a Service Worker, and a bare
    // reference to it throws a ReferenceError rather than a DOMException, so it
    // would escape the catch below and take this module -- and with it the whole
    // browser entry point -- down on import. `typeof` covers both realms: it is
    // false where there is no storage, and still throws the SecurityError that a
    // sandboxed iframe raises from the getter.
    // The method check is for runtimes that define the global without a working
    // implementation behind it, such as Node without `--localstorage-file`.
    hasStorage = typeof localStorage !== 'undefined' && typeof localStorage.getItem === 'function';
    if (hasStorage) {
      // Attempt to store and read entries from the local storage to detect Private
      // Mode on Safari on iOS (see #49)
      // If the key was not used before, we remove it from local storage again to
      // not cause confusion where the entry came from.
      const key = 'tusSupport';
      const originalValue = localStorage.getItem(key);
      localStorage.setItem(key, String(originalValue));
      if (originalValue == null) localStorage.removeItem(key);
    }
  } catch (e) {
    // If we try to access localStorage inside a sandboxed iframe, a SecurityError
    // is thrown. When in private mode on iOS Safari, a QuotaExceededError is
    // thrown (see #49)
    // TODO: Replace `code` with `name`
    if (e instanceof DOMException && (e.code === e.SECURITY_ERR || e.code === e.QUOTA_EXCEEDED_ERR)) {
      hasStorage = false;
    } else {
      throw e;
    }
  }
  const canStoreURLs = hasStorage;
  class WebStorageUrlStorage {
    _findAllUploads() {
      const results = this._findEntries('tus::');
      return Promise.resolve(results);
    }
    _findUploadsByFingerprint(fingerprint) {
      const results = this._findEntries(`tus::${fingerprint}::`);
      return Promise.resolve(results);
    }
    _removeUpload(urlStorageKey) {
      localStorage.removeItem(urlStorageKey);
      return Promise.resolve();
    }
    _addUpload(fingerprint, upload) {
      const id = Math.round(Math.random() * 1e12);
      const key = `tus::${fingerprint}::${id}`;
      localStorage.setItem(key, JSON.stringify(upload));
      return Promise.resolve(key);
    }
    _findEntries(prefix) {
      const results = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key == null) {
          throw new Error(`didn't find key for item ${i}`);
        }

        // Ignore entires that are not from tus-js-client
        if (key.indexOf(prefix) !== 0) continue;
        const item = localStorage.getItem(key);
        if (item == null) {
          throw new Error(`didn't find item for key ${key}`);
        }
        try {
          // TODO: Validate JSON
          const upload = JSON.parse(item);
          upload.urlStorageKey = key;
          results.push(upload);
        } catch (_e) {
          // The JSON parse error is intentionally ignored here, so a malformed
          // entry in the storage cannot prevent an upload.
        }
      }
      return results;
    }
  }

  var isStream_1;
  var hasRequiredIsStream;

  function requireIsStream () {
  	if (hasRequiredIsStream) return isStream_1;
  	hasRequiredIsStream = 1;

  	const isStream = stream =>
  		stream !== null &&
  		typeof stream === 'object' &&
  		typeof stream.pipe === 'function';

  	isStream.writable = stream =>
  		isStream(stream) &&
  		stream.writable !== false &&
  		typeof stream._write === 'function' &&
  		typeof stream._writableState === 'object';

  	isStream.readable = stream =>
  		isStream(stream) &&
  		stream.readable !== false &&
  		typeof stream._read === 'function' &&
  		typeof stream._readableState === 'object';

  	isStream.duplex = stream =>
  		isStream.writable(stream) &&
  		isStream.readable(stream);

  	isStream.transform = stream =>
  		isStream.duplex(stream) &&
  		typeof stream._transform === 'function';

  	isStream_1 = isStream;
  	return isStream_1;
  }

  var isStreamExports = requireIsStream();

  class XHRHttpStack {
    _createRequest(method, url) {
      return new XHRRequest(method, url);
    }
    _getName() {
      return 'XHRHttpStack';
    }
  }
  class XHRRequest {
    _xhr = new XMLHttpRequest();
    _method;
    _url;
    _headers = {};
    constructor(method, url) {
      this._xhr.open(method, url, true);
      this._method = method;
      this._url = url;
    }
    _getMethod() {
      return this._method;
    }
    _getURL() {
      return this._url;
    }
    _setHeader(header, value) {
      this._xhr.setRequestHeader(header, value);
      this._headers[header] = value;
    }
    _getHeader(header) {
      return this._headers[header];
    }
    _setProgressHandler(progressHandler) {
      // Test support for progress events before attaching an event listener
      if (!('upload' in this._xhr)) {
        return;
      }
      this._xhr.upload.onprogress = e => {
        if (!e.lengthComputable) {
          return;
        }
        progressHandler(e.loaded);
      };
    }
    _send(body) {
      if (isStreamExports.readable(body)) {
        throw new Error('Using a Node.js readable stream as HTTP request body is not supported using the XMLHttpRequest HTTP stack.');
      }
      return new Promise((resolve, reject) => {
        this._xhr.onload = () => {
          resolve(new XHRResponse(this._xhr));
        };
        this._xhr.onerror = err => {
          reject(err);
        };
        this._xhr.onabort = () => {
          reject(new DOMException('Request was aborted', 'AbortError'));
        };
        this._xhr.send(body);
      });
    }
    _abort() {
      // Note: Calling abort() triggers the `abort` event, but no `error` event.
      this._xhr.abort();
      return Promise.resolve();
    }
    _getUnderlyingObject() {
      return this._xhr;
    }
  }
  class XHRResponse {
    _xhr;
    constructor(xhr) {
      this._xhr = xhr;
    }
    _getStatus() {
      return this._xhr.status;
    }
    _getHeader(header) {
      return this._xhr.getResponseHeader(header) || undefined;
    }
    _getBody() {
      return this._xhr.responseText;
    }
    _getUnderlyingObject() {
      return this._xhr;
    }
  }

  const defaultOptions = {
    ...defaultOptions$1,
    _httpStack: new XHRHttpStack(),
    _fileReader: new BrowserFileReader(),
    _urlStorage: canStoreURLs ? new WebStorageUrlStorage() : new NoopUrlStorage(),
    _fingerprint: fingerprint
  };
  class Upload extends BaseUpload {
    constructor(file, options = {}) {
      const allOpts = {
        ...defaultOptions,
        ...options
      };
      super(file, allOpts);
    }
    static _terminate(url, options = {}) {
      const allOpts = {
        ...defaultOptions,
        ...options
      };
      return terminate(url, allOpts);
    }
  }

  const deleteUpload = async (url, csrfToken) => new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("DELETE", url);
    xhr.addEventListener("load", () => {
      if (xhr.status === 204) {
        resolve();
      } else {
        reject(new Error("Delete failed"));
      }
    });
    xhr.setRequestHeader("Tus-Resumable", "1.0.0");
    xhr.setRequestHeader("X-CSRFToken", csrfToken);
    xhr.send(null);
  });

  class TusUpload extends BaseUpload$1 {
    _onError;
    _onProgress;
    _onSuccess;
    _csrfToken;
    _id;
    _upload;
    constructor({
      _chunkSize: chunkSize,
      _csrfToken: csrfToken,
      _fieldName: fieldName,
      _file: file,
      _formId: formId,
      _retryDelays: retryDelays,
      _uploadIndex: uploadIndex,
      _uploadUrl: uploadUrl
    }) {
      super({
        _name: file.name,
        _status: "uploading",
        _type: "tus",
        _uploadIndex: uploadIndex
      });
      this._csrfToken = csrfToken;
      this._upload = new Upload(file, {
        _chunkSize: chunkSize,
        _endpoint: uploadUrl,
        _metadata: {
          fieldName: fieldName,
          filename: file.name,
          formId: formId
        },
<<<<<<< HEAD
        _onAfterResponse: this._handleAfterResponse,
        _onBeforeRequest: this._addCsrTokenToRequest,
        _onError: this._handleError,
        _onProgress: this._handleProgress,
        _onSuccess: this._handleSuccess,
        // Don't leave an entry in localStorage for every uploaded file
        _removeFingerprintOnSuccess: true,
        _retryDelays: retryDelays ?? DEFAULT_RETRY_DELAYS
=======
        onAfterResponse: this._handleAfterResponse,
        onBeforeRequest: this._addCsrTokenToRequest,
        onError: this._handleError,
        onProgress: this._handleProgress,
        onSuccess: this._handleSuccess,
        // Don't leave an entry in localStorage for every uploaded file
        removeFingerprintOnSuccess: true,
        retryDelays: retryDelays ?? DEFAULT_RETRY_DELAYS
>>>>>>> master
      });
      this._onError = undefined;
      this._onProgress = undefined;
      this._onSuccess = undefined;
    }
    async abort() {
      await this._upload._abort(true);
    }
    async delete() {
      if (!this._upload._url) {
        return;
      }
      await deleteUpload(this._upload._url, this._csrfToken);
    }
    getId() {
      return this._id;
    }
    _getInitialFile() {
      return {
        id: this._id,
        name: this.name,
        size: this.getSize(),
        type: "tus",
        url: ""
      };
    }
    getSize() {
      return this._upload._file.size;
    }
    _start() {
      this._upload._start();
    }
    _addCsrTokenToRequest = request => {
      request._setHeader("X-CSRFToken", this._csrfToken);
    };
    _handleAfterResponse = (_request, response) => {
      const resourceId = response._getHeader("ResourceId");
      if (resourceId) {
        this._id = resourceId;
      }
    };
    _handleError = error => {
      if (this._onError) {
        this._onError(error);
      } else {
        throw error;
      }
    };
    _handleProgress = (bytesSent, bytesTotal) => {
      if (this._onProgress) {
        this._onProgress(bytesSent, bytesTotal ?? 0);
      }
    };
    _handleSuccess = () => {
      if (this._onSuccess) {
        this._onSuccess();
      }
    };
  }

  class BaseUploadedFile extends BaseUpload$1 {
    _size;
    constructor({
      _name: name,
      _size: size,
      _type: type,
      _uploadIndex: uploadIndex
    }) {
      super({
        _name: name,
        _status: "done",
        _type: type,
        _uploadIndex: uploadIndex
      });
      this._size = size;
    }
    abort() {
      return Promise.resolve();
    }
    delete() {
      return Promise.resolve();
    }
    getSize() {
      return this._size;
    }
  }
  class PlaceholderFile extends BaseUploadedFile {
    _id;
    constructor(initialFile, uploadIndex) {
      super({
        _name: initialFile.name,
        _size: initialFile.size,
        _type: "placeholder",
        _uploadIndex: uploadIndex
      });
      this._id = initialFile.id;
    }
    getId() {
      return undefined;
    }
    _getInitialFile() {
      return {
        id: this._id,
        name: this.name,
        size: this._size,
        type: "placeholder"
      };
    }
  }
  class ExistingFile extends BaseUploadedFile {
    constructor(initialFile, uploadIndex) {
      super({
        _name: initialFile.name,
        _size: initialFile.size,
        _type: "existing",
        _uploadIndex: uploadIndex
      });
    }
    getId() {
      return undefined;
    }
    _getInitialFile() {
      return {
        name: this.name,
        size: this._size,
        type: "existing"
      };
    }
  }
  class UploadedS3File extends BaseUploadedFile {
    _id;
    _key;
    constructor(initialFile, uploadIndex) {
      super({
        _name: initialFile.original_name || initialFile.name,
        _size: initialFile.size,
        _type: "uploadedS3",
        _uploadIndex: uploadIndex
      });
      this._id = initialFile.id;
      this._key = initialFile.name;
    }
    getId() {
      return this._id;
    }
    _getInitialFile() {
      return {
        id: this._id,
        name: this._key,
        original_name: this.name,
        size: this._size,
        type: "s3"
      };
    }
  }
  class UploadedTusFile extends BaseUploadedFile {
    _csrfToken;
    _id;
    _url;
    constructor({
      _csrfToken: csrfToken,
      _initialFile: initialFile,
      _uploadIndex: uploadIndex,
      _uploadUrl: uploadUrl
    }) {
      super({
        _name: initialFile.name,
        _size: initialFile.size,
        _type: "uploadedTus",
        _uploadIndex: uploadIndex
      });
      this._csrfToken = csrfToken;
      this._id = initialFile.id;
      this._url = `${uploadUrl}${initialFile.id}`;
    }
    async delete() {
      await deleteUpload(this._url, this._csrfToken);
    }
    getId() {
      return this._id;
    }
    _getInitialFile() {
      return {
        id: this._id,
        name: this.name,
        size: this._size,
        type: "tus",
        url: ""
      };
    }
  }
  const createUploadedFile = ({
    _csrfToken: csrfToken,
    _initialFile: initialFile,
    _uploadIndex: uploadIndex,
    _uploadUrl: uploadUrl
  }) => {
    switch (initialFile.type) {
      case "existing":
        return new ExistingFile(initialFile, uploadIndex);
      case "placeholder":
        return new PlaceholderFile(initialFile, uploadIndex);
      case "s3":
        return new UploadedS3File(initialFile, uploadIndex);
      case "tus":
        return new UploadedTusFile({
          _csrfToken: csrfToken,
          _initialFile: initialFile,
          _uploadIndex: uploadIndex,
          _uploadUrl: uploadUrl
        });
    }
  };

  class FileField {
    _acceptedFileTypes;
    _callbacks;
    _chunkSize;
    _csrfToken;
    _fieldName;
    _form;
    _formId;
    _multiple;
    _nextUploadIndex;
    _prefix;
    _renderer;
    _retryDelays;
    _s3UploadDir;
    _supportDropArea;
    _uploads;
    _uploadUrl;
    constructor({
      _callbacks: callbacks,
      _chunkSize: chunkSize,
      _csrfToken: csrfToken,
      _fieldName: fieldName,
      _form: form,
      _formId: formId,
      _initial: initial,
      _input: input,
      _multiple: multiple,
      _parent: parent,
      _prefix: prefix,
      _retryDelays: retryDelays,
      _s3UploadDir: s3UploadDir,
      _skipRequired: skipRequired,
      _supportDropArea: supportDropArea,
      _translations: translations,
      _uploadUrl: uploadUrl
    }) {
      this._callbacks = callbacks;
      this._chunkSize = chunkSize;
      this._csrfToken = csrfToken;
      this._fieldName = fieldName;
      this._form = form;
      this._formId = formId;
      this._multiple = multiple;
      this._prefix = prefix;
      this._retryDelays = retryDelays;
      this._s3UploadDir = s3UploadDir;
      this._supportDropArea = supportDropArea && !input.disabled;
      this._uploadUrl = uploadUrl;
      this._acceptedFileTypes = new AcceptedFileTypes(input.accept);
      this._uploads = [];
      this._nextUploadIndex = 0;
      this._renderer = new RenderUploadFile({
        _clickableFilenames: callbacks.onClick != null,
        _input: input,
        _parent: parent,
        _skipRequired: skipRequired,
        _translations: translations
      });
      const filesContainer = this._renderer._container;

      // No drop area for a disabled input
      if (this._supportDropArea) {
        this._initDropArea(filesContainer, input.accept);
      }
      this._addInitialFiles(initial);
      this._checkDropHint();
      input.addEventListener("change", this._onChange);
      filesContainer.addEventListener("click", this._handleClick);
    }
    _addInitialFiles(initialFiles) {
      if (initialFiles.length === 0) {
        return;
      }
      const {
        _multiple: multiple,
        _renderer: renderer
      } = this;
      const addInitialFile = initialFile => {
        const {
          size
        } = initialFile;
        const name = initialFile.type === "s3" && initialFile.original_name ? initialFile.original_name : initialFile.name;
        const element = renderer._addUploadedFile(name, this._nextUploadIndex, size);
        const upload = createUploadedFile({
          _csrfToken: this._csrfToken,
          _initialFile: initialFile,
          _uploadIndex: this._nextUploadIndex,
          _uploadUrl: this._uploadUrl
        });
        this._uploads.push(upload);
        this._emitEvent("addUpload", element, upload);
      };
      if (multiple) {
        for (const file of initialFiles) {
          addInitialFile(file);
          this._nextUploadIndex += 1;
        }
      } else {
        const initialFile = initialFiles[0];
        if (initialFile) {
          addInitialFile(initialFile);
        }
      }
    }
    _checkDropHint() {
      if (!this._supportDropArea) {
        return;
      }
      const nonEmptyUploads = this._uploads.filter(e => Boolean(e));
      if (nonEmptyUploads.length === 0) {
        this._renderer._renderDropHint();
      } else {
        this._renderer._removeDropHint();
      }
    }
    _emitEvent(eventName, element, upload) {
      const detail = {
        element,
        fieldName: this._fieldName,
        fileName: upload.name,
        metaDataField: this._getMetaDataField(),
        upload
      };
      this._form.dispatchEvent(new CustomEvent(eventName, {
        bubbles: true,
        detail
      }));
    }
    _findUploadByName(fileName) {
      return this._uploads.find(upload => upload.name === fileName);
    }
    _getMetaDataField() {
      return findInput(this._form, getMetadataFieldName(this._fieldName, this._prefix), this._prefix);
    }
    _getUploadByIndex(uploadIndex) {
      return this._uploads.find(upload => upload.uploadIndex === uploadIndex);
    }
    async _handleCancel(upload, moveFocus = false) {
      this._renderer._disableCancel(upload.uploadIndex);
      await upload.abort();
      this._removeUploadFromList(upload, moveFocus);
      this._renderer._announce("{filename} removed", upload.name);
    }
    _handleClick = e => {
      const target = e.target;
      const getUpload = () => {
        const dataIndex = target.dataset.index;
        if (!dataIndex) {
          return undefined;
        }
        const uploadIndex = parseInt(dataIndex, 10);
        return this._getUploadByIndex(uploadIndex);
      };
      if (target.classList.contains("dff-delete")) {
        const upload = getUpload();
        if (upload) {
          void this._removeExistingUpload(upload, true);
        }
      } else if (target.classList.contains("dff-cancel")) {
        const upload = getUpload();
        if (upload) {
          void this._handleCancel(upload, true);
        }
      } else if (target.classList.contains("dff-filename")) {
        e.preventDefault();
        const upload = getUpload();
        if (upload?.status === "done" && this._callbacks.onClick) {
          this._callbacks.onClick({
            fieldName: this._fieldName,
            fileName: upload.name,
            id: upload.getId(),
            type: upload.type
          });
        }
      }
    };
    _handleError = (upload, error) => {
      this._renderer._setError(upload.uploadIndex);
      this._renderer._announce("Upload failed: {filename}", upload.name);
      upload.status = "error";
      const {
        onError
      } = this._callbacks;
      if (onError) {
        onError(error, upload);
      }
    };
    _handleInvalidFiles = files => {
      this._renderer._setErrorInvalidFiles(files);
    };
    _handleProgress = (upload, bytesUploaded, bytesTotal) => {
      const percentage = bytesTotal === 0 ? "0" : (bytesUploaded / bytesTotal * 100).toFixed(2);
      this._renderer._updateProgress(upload.uploadIndex, percentage);
      const {
        onProgress
      } = this._callbacks;
      if (onProgress) {
        onProgress(bytesUploaded, bytesTotal, upload);
      }
    };
    _handleSuccess = upload => {
      const {
        _renderer: renderer
      } = this;
      this._updatePlaceholderInput();
      renderer._clearInput();
      renderer._setSuccess(upload.uploadIndex, upload.getSize());
      renderer._announce("{filename} uploaded", upload.name);
      upload.status = "done";
      const {
        onSuccess
      } = this._callbacks;
      const element = this._renderer._findFileDiv(upload.uploadIndex);
      if (element) {
        this._emitEvent("uploadComplete", element, upload);
      }
      if (onSuccess) {
        onSuccess(upload);
      }
    };
    _initDropArea(container, inputAccept) {
      new DropArea({
        _container: container,
        _inputAccept: inputAccept,
        _onUploadFiles: this._uploadFiles,
        _renderer: this._renderer
      });
    }
    _onChange = e => {
      const files = e.target.files ?? [];
      const acceptedFiles = [];
      const invalidFiles = [];
      for (const file of files) {
        if (this._acceptedFileTypes._isAccepted(file)) {
          acceptedFiles.push(file);
        } else {
          invalidFiles.push(file);
        }
      }
      this._handleInvalidFiles([...invalidFiles]);
      void this._uploadFiles([...acceptedFiles]);
      this._renderer._clearInput();
    };

    // moveFocus: whether the user removed the file, with the delete or cancel
    // button, and the focus should not be lost
    async _removeExistingUpload(upload, moveFocus = false) {
      const element = this._renderer._findFileDiv(upload.uploadIndex);
      if (element) {
        this._emitEvent("removeUpload", element, upload);
      }
      if (upload.status === "uploading") {
        this._renderer._disableCancel(upload.uploadIndex);
        await upload.abort();
      } else if (upload.status === "done") {
        this._renderer._disableDelete(upload.uploadIndex);
        try {
          await upload.delete();
        } catch {
          this._renderer._setDeleteFailed(upload.uploadIndex, moveFocus);
          this._renderer._announce("Delete failed: {filename}", upload.name);
          return;
        }
      }
      this._removeUploadFromList(upload, moveFocus);
      this._updatePlaceholderInput();
      this._renderer._announce("{filename} removed", upload.name);
    }
    _removeUploadFromList(upload, moveFocus = false) {
      this._renderer._deleteFile(upload.uploadIndex, moveFocus);
      const index = this._uploads.indexOf(upload);
      if (index >= 0) {
        this._uploads.splice(index, 1);
      }
      this._checkDropHint();
      const {
        onDelete
      } = this._callbacks;
      if (onDelete) {
        onDelete(upload);
      }
    }
    _updatePlaceholderInput() {
      const input = findInput(this._form, getUploadsFieldName(this._fieldName, this._prefix), this._prefix);
      if (!input) {
        return;
      }
      const placeholdersInfo = this._uploads.map(upload => upload._getInitialFile());
      input.value = JSON.stringify(placeholdersInfo);
    }
    async _uploadFile(file) {
      const createUpload = () => {
        const {
          _csrfToken: csrfToken,
          _s3UploadDir: s3UploadDir
        } = this;
        if (s3UploadDir != null) {
          return new S3Upload({
            _csrfToken: csrfToken,
            _endpoint: uploadUrl,
            _file: file,
            _retryDelays: this._retryDelays,
            _s3UploadDir: s3UploadDir,
            _uploadIndex: newUploadIndex
          });
        } else {
          return new TusUpload({
            _chunkSize: this._chunkSize,
            _csrfToken: this._csrfToken,
            _fieldName: fieldName,
            _file: file,
            _formId: formId,
            _retryDelays: this._retryDelays,
            _uploadIndex: newUploadIndex,
            _uploadUrl: uploadUrl
          });
        }
      };
      const {
        _fieldName: fieldName,
        _formId: formId,
        _renderer: renderer,
        _uploadUrl: uploadUrl
      } = this;
      const fileName = file.name;
      const existingUpload = this._findUploadByName(fileName);
      const newUploadIndex = existingUpload ? existingUpload.uploadIndex : this._nextUploadIndex;
      if (!existingUpload) {
        this._nextUploadIndex += 1;
      }
      if (existingUpload) {
        await this._removeExistingUpload(existingUpload);
      }
      const upload = createUpload();
      upload._onError = error => {
        this._handleError(upload, error);
      };
      upload._onProgress = (bytesUploaded, bytesTotal) => {
        this._handleProgress(upload, bytesUploaded, bytesTotal);
      };
      upload._onSuccess = () => {
        this._handleSuccess(upload);
      };
      upload._start();
      this._uploads.push(upload);
      const element = renderer._addNewUpload(fileName, newUploadIndex);
      this._emitEvent("addUpload", element, upload);
    }
    _uploadFiles = async files => {
      if (files.length === 0) {
        return;
      }
      if (!this._multiple) {
        // Remove the current file like the delete button does: abort an upload that
        // is still running, and delete an uploaded file from the server.
        // Iterate over a copy, because removing an upload changes this.uploads.
        for (const upload of this._uploads.slice()) {
          await this._removeExistingUpload(upload);
        }
        const file = files[0];
        if (file) {
          await this._uploadFile(file);
        }
      } else {
        for (const file of files) {
          await this._uploadFile(file);
        }
      }
      this._checkDropHint();
    };
  }

  const initUploadFields = (form, options = {}) => {
    const matchesPrefix = fieldName => {
      if (!options.prefix) {
        return true;
      }
      return fieldName.startsWith(`${options.prefix}-`);
    };
    const getPrefix = () => options.prefix ?? null;
    const getInputValue = fieldName => getInputValueForFormAndPrefix(form, fieldName, getPrefix());
    const getInitialFiles = fieldName => {
      const data = getInputValue(getUploadsFieldName(fieldName, getPrefix()));
      if (!data) {
        return [];
      }
      return JSON.parse(data).filter(file => file.type);
    };
    const uploadUrl = getInputValue("upload_url");
    const formId = getInputValue("form_id");
    const s3UploadDir = getInputValue("s3_upload_dir");
    const skipRequired = options.skipRequired ?? false;
    const prefix = getPrefix();
    const csrfToken = findInput(form, "csrfmiddlewaretoken", null)?.value;
    if (!csrfToken) {
      throw new Error("Csrf token not found");
    }
    if (!formId || !uploadUrl) {
      return;
    }
    form.querySelectorAll(".dff-uploader").forEach(uploaderDiv => {
      const container = uploaderDiv.querySelector(".dff-container");
      if (!container) {
        return;
      }
      const input = container.querySelector("input[type=file]");
      if (!(input && matchesPrefix(input.name))) {
        return;
      }
      const fieldName = input.name;
      const {
        multiple
      } = input;
      const initial = getInitialFiles(fieldName);
      const dataTranslations = container.dataset.translations;
      const translations = dataTranslations ? JSON.parse(dataTranslations) : {};
      const supportDropArea = !(options.supportDropArea === false);
      new FileField({
        _callbacks: options.callbacks ?? {},
        _chunkSize: options.chunkSize ?? 2621440,
        _csrfToken: csrfToken,
        _fieldName: fieldName,
        _form: form,
        _formId: formId,
        _initial: initial,
        _input: input,
        _multiple: multiple,
        _parent: container,
        _prefix: prefix,
        _retryDelays: options.retryDelays ?? null,
        _s3UploadDir: s3UploadDir ?? null,
        _skipRequired: skipRequired,
        _supportDropArea: supportDropArea,
        _translations: translations,
        _uploadUrl: uploadUrl
      });
    });
  };

  const initFormSet = (form, optionsParam) => {
    let options;
    if (typeof optionsParam === "string") {
      options = {
        prefix: optionsParam
      };
    } else {
      options = optionsParam;
    }
    const prefix = options.prefix ?? "form";
    const totalFormsValue = getInputValueForFormAndPrefix(form, "TOTAL_FORMS", prefix);
    if (!totalFormsValue) {
      return;
    }
    const formCount = parseInt(totalFormsValue, 10);
    for (let i = 0; i < formCount; i += 1) {
      const subFormPrefix = getInputNameWithPrefix(i.toString(), null);
      initUploadFields(form, {
        ...options,
        prefix: `${prefix}-${subFormPrefix}`
      });
    }
  };

  // The detail of the addUpload, removeUpload and uploadComplete events is public
  // API. Exporting the type keeps its names in the bundle (see the entry option of
  // babel-plugin-prefix-private-members).

  window.autoInitFileForms = autoInitFileForms;
  window.initFormSet = initFormSet;
  window.initUploadFields = initUploadFields;

})();
//# sourceMappingURL=file_form.js.map
