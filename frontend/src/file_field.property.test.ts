import * as fc from "fast-check";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type BaseUpload from "./uploads/base_upload.ts";
import type { InitialFile } from "./uploads/base_upload.ts";

import { getNumRuns, PROPERTY_TEST_TIMEOUT } from "../testSetup/property_testing.ts";
import FileField from "./file_field.ts";
import S3Upload from "./uploads/s3_upload.ts";
import TusUpload from "./uploads/tus_upload.ts";
import { UploadedTusFile } from "./uploads/uploaded_file.ts";

type Action =
  | { fileNumber: number; kind: "cancel" | "delete" | "fail" | "finish" }
  | { kind: "respond"; requestNumber: number; response: ServerResponse }
  | { kind: "select"; names: string[] };

// A request to abort an upload or to delete an uploaded file
interface PendingRequest {
  reject: (error: Error) => void;
  resolve: () => void;
  upload: BaseUpload;
}

// - completed-first, completed-last: the server completed the upload just before the
//   abort request. So, the request fails, and the upload succeeds before or after that.
type ServerResponse = "completed-first" | "completed-last" | "error" | "ok";

let pendingRequests: PendingRequest[] = [];

const createDeferred = () => {
  let reject!: (error: Error) => void;
  let resolve!: () => void;
  const promise = new Promise<void>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });

  return { promise, reject, resolve };
};

beforeEach(() => {
  pendingRequests = [];

  function sendRequest(this: BaseUpload): Promise<void> {
    const { promise, reject, resolve } = createDeferred();
    pendingRequests.push({ reject, resolve, upload: this });
    return promise;
  }

  for (const uploadClass of [S3Upload, TusUpload]) {
    vi.spyOn(uploadClass.prototype, "start").mockImplementation(() => {
      // The test calls onSuccess or onError
    });
    vi.spyOn(uploadClass.prototype, "abort").mockImplementation(sendRequest);
  }

  // Deleting an existing file or an S3 file doesn't need a request
  vi.spyOn(TusUpload.prototype, "delete").mockImplementation(sendRequest);
  vi.spyOn(UploadedTusFile.prototype, "delete").mockImplementation(sendRequest);
});

afterEach(() => {
  vi.restoreAllMocks();
});

// Wait until the promise callbacks are done
const flush = () =>
  new Promise<void>(resolve => {
    setImmediate(resolve);
  });

interface ModelFile {
  // Is there a request to delete the file on the server?
  hasDeleteRequest: boolean;
  isRemoving: boolean;
  name: string;
  status: "done" | "error" | "uploading";
  // The selections that continue after this file is removed
  waitingSelections: Selection[];
}

// The names of the selected files that aren't uploading yet
type Selection = string[];

// What the user expects to see
class Model {
  public deletedCount = 0;
  public files: ModelFile[];
  public finishedCount = 0;

  private readonly isS3: boolean;
  private readonly multiple: boolean;

  constructor(initial: InitialFile[], multiple: boolean, isS3: boolean) {
    this.files = initial.map(({ name, type }) => ({
      hasDeleteRequest: type === "tus",
      isRemoving: false,
      name,
      status: "done",
      waitingSelections: []
    }));
    this.isS3 = isS3;
    this.multiple = multiple;
  }

  public finish(file: ModelFile): void {
    file.status = "done";
    file.hasDeleteRequest = !this.isS3;
    this.finishedCount += 1;
  }

  // The file can't be deleted, so it isn't replaced either
  public keep(file: ModelFile): void {
    const selections = file.waitingSelections;
    file.isRemoving = false;
    file.waitingSelections = [];

    for (const selection of selections) {
      selection.shift();
      this.select(selection);
    }
  }

  public remove(file: ModelFile): void {
    this.files.splice(this.files.indexOf(file), 1);
    this.deletedCount += 1;

    for (const selection of file.waitingSelections) {
      this.select(selection);
    }
  }

  // Upload the files one by one. A file replaces the file with the same name, or the
  // current file if the field isn't multiple.
  public select(selection: Selection): void {
    while (selection[0] !== undefined) {
      const name = selection[0];
      const fileToReplace = this.files.find(
        file => !this.multiple || file.name === name
      );

      if (fileToReplace) {
        this.startRemoving(fileToReplace);

        if (fileToReplace.isRemoving) {
          fileToReplace.waitingSelections.push(selection);
          return;
        }
      } else {
        this.files.push({
          hasDeleteRequest: false,
          isRemoving: false,
          name,
          status: "uploading",
          waitingSelections: []
        });
        selection.shift();
      }
    }
  }

  public startRemoving(file: ModelFile): void {
    if (
      file.status === "uploading" ||
      (file.status === "done" && file.hasDeleteRequest)
    ) {
      file.isRemoving = true;
    } else {
      this.remove(file);
    }
  }
}

const createFileField = (
  initial: InitialFile[],
  multiple: boolean,
  isS3: boolean
) => {
  const form = document.createElement("form");
  const parent = document.createElement("div");
  const input = document.createElement("input");
  input.type = "file";
  input.name = "input_file";

  const uploadsInput = document.createElement("input");
  uploadsInput.type = "hidden";
  uploadsInput.name = "input_file-uploads";
  uploadsInput.value = JSON.stringify(initial);

  parent.append(input);
  form.append(uploadsInput, parent);
  document.body.replaceChildren(form);

  const onDelete = vi.fn();
  const onSuccess = vi.fn();
  const fileField = new FileField({
    callbacks: { onDelete, onSuccess },
    chunkSize: 1024,
    csrfToken: "token1",
    fieldName: "input_file",
    form,
    formId: "id1",
    initial,
    input,
    multiple,
    parent,
    prefix: null,
    retryDelays: null,
    s3UploadDir: isS3 ? "dir1" : null,
    skipRequired: false,
    supportDropArea: true,
    translations: {},
    uploadUrl: "/upload/"
  });

  return { fileField, input, onDelete, onSuccess, parent, uploadsInput };
};

type Page = ReturnType<typeof createFileField>;

const selectFiles = ({ input }: Page, names: string[]) => {
  Object.defineProperty(input, "files", {
    configurable: true,
    value: names.map(name => new File(["test"], name))
  });
  input.dispatchEvent(new Event("change"));
};

const getVisibleFiles = ({ parent }: Page) =>
  [...parent.querySelectorAll(".dff-file")].map(element => {
    const button = element.querySelector<HTMLButtonElement>(
      ".dff-cancel, .dff-delete"
    );

    return {
      button: button?.className.split(" ")[0],
      isDisabled: button?.disabled ?? false,
      isFailed: element.classList.contains("dff-upload-fail"),
      name: element.querySelector(".dff-filename")?.textContent
    };
  });

const getExpectedVisibleFiles = ({ files }: Model) =>
  files.map(({ isRemoving, name, status }) => ({
    button: { done: "dff-delete", error: undefined, uploading: "dff-cancel" }[
      status
    ],
    isDisabled: isRemoving,
    isFailed: status === "error",
    name
  }));

const checkPage = (page: Page, model: Model) => {
  expect(page.parent.querySelector(".dff-drop-hint") !== null).toBe(
    model.files.length === 0
  );

  // The form has all uploaded files. An upload that is still running can also be in
  // it, but not a file that is removed or has failed.
  const submitted = (
    JSON.parse(page.uploadsInput.value) as {
      name: string;
      original_name?: string;
    }[]
  ).map(file => file.original_name ?? file.name);
  const getNames = (...statuses: ModelFile["status"][]) =>
    model.files
      .filter(({ status }) => statuses.includes(status))
      .map(({ name }) => name);

  expect(submitted).toStrictEqual([...new Set(submitted)]);
  expect(submitted).toStrictEqual(
    expect.arrayContaining(getNames("done")) as unknown
  );
  expect(getNames("done", "uploading")).toStrictEqual(
    expect.arrayContaining(submitted) as unknown
  );

  expect(page.onSuccess).toHaveBeenCalledTimes(model.finishedCount);
  expect(page.onDelete).toHaveBeenCalledTimes(model.deletedCount);
};

const pick = <T>(items: T[], number: number): T | undefined =>
  items[number % Math.max(1, items.length)];

const respond = (
  model: Model,
  requestNumber: number,
  response: ServerResponse
) => {
  const request = pick(pendingRequests, requestNumber);
  const file = model.files.find(({ name }) => name === request?.upload.name);

  if (!request || !file) {
    return;
  }

  pendingRequests.splice(pendingRequests.indexOf(request), 1);

  const { reject, resolve, upload } = request;

  if (file.status === "uploading") {
    const succeed = () => {
      (upload as Partial<Pick<S3Upload, "onSuccess">>).onSuccess?.();
    };

    if (response === "ok") {
      resolve();
    } else if (response === "completed-first") {
      succeed();
      model.finishedCount += 1;
      reject(new Error("Not found"));
    } else {
      reject(new Error("Not found"));

      if (response === "completed-last") {
        // This is ignored, because the user doesn't see the file anymore
        setImmediate(succeed);
      }
    }

    // The user doesn't want the file, also if the server couldn't remove it
    model.remove(file);
  } else if (response === "ok") {
    resolve();
    model.remove(file);
  } else {
    reject(new Error("Delete failed"));
    model.keep(file);
  }
};

const clickButton = (
  page: Page,
  file: ModelFile,
  selector: string
) => {
  const element = [...page.parent.querySelectorAll(".dff-file")].find(
    ({ firstElementChild }) => firstElementChild?.textContent === file.name
  );
  element?.querySelector<HTMLButtonElement>(selector)?.click();
};

const runAction = (page: Page, model: Model, action: Action) => {
  if (action.kind === "respond") {
    respond(model, action.requestNumber, action.response);
    return;
  }

  if (action.kind === "select") {
    // Several selections can continue at the same time. If more than one of them has
    // several files, then the result depends on the order of the promise callbacks.
    const isWaiting = model.files.some(f => f.waitingSelections.length > 0);
    const names = isWaiting ? action.names.slice(0, 1) : action.names;

    selectFiles(page, names);
    model.select(page.fileField.multiple ? [...names] : names.slice(0, 1));
    return;
  }

  const status = action.kind === "delete" ? "done" : "uploading";
  const file = pick(
    model.files.filter(f => f.status === status && !f.isRemoving),
    action.fileNumber
  );

  if (!file) {
    return;
  }

  const upload = page.fileField.findUploadByName(file.name) as TusUpload;

  switch (action.kind) {
    case "cancel":
      clickButton(page, file, ".dff-cancel");
      model.startRemoving(file);
      break;

    case "delete":
      clickButton(page, file, ".dff-delete");
      model.startRemoving(file);
      break;

    case "fail":
      upload.onError?.(new Error("Upload failed"));
      file.status = "error";
      break;

    case "finish":
      upload.onSuccess?.();
      model.finish(file);
      break;
  }
};

const initialFiles: InitialFile[] = [
  { name: "existing.txt", size: 1, type: "existing" },
  { id: "id1", name: "uploaded.txt", size: 1, type: "tus", url: "" }
];

const actions: fc.Arbitrary<Action[]> = fc.array(
  fc.oneof(
    fc.record({
      fileNumber: fc.nat({ max: 5 }),
      kind: fc.constantFrom("cancel", "delete", "fail", "finish", "finish")
    }),
    fc.record({
      kind: fc.constant("respond"),
      requestNumber: fc.nat({ max: 5 }),
      response: fc.constantFrom<ServerResponse>(
        "completed-first",
        "completed-last",
        "error",
        "ok",
        "ok"
      )
    }),
    fc.record({
      kind: fc.constant("select"),
      names: fc.uniqueArray(
        fc.constantFrom("a.txt", "b.txt", "existing.txt", "uploaded.txt"),
        { maxLength: 3, minLength: 1 }
      )
    })
  ),
  { maxLength: 25 }
);

test(
  "shows and submits the right files after random actions",
  { timeout: PROPERTY_TEST_TIMEOUT },
  async () => {
    await fc.assert(
      fc.property(
        fc.record({
          actions,
          initial: fc.subarray(initialFiles),
          isS3: fc.boolean(),
          multiple: fc.boolean()
        }),
        async ({ actions, initial, isS3, multiple }) => {
          const shownFiles = multiple ? initial : initial.slice(0, 1);
          const page = createFileField(shownFiles, multiple, isS3);
          const model = new Model(shownFiles, multiple, isS3);
          pendingRequests = [];

          for (const action of actions) {
            runAction(page, model, action);
            await flush();
            await flush();

            expect(getVisibleFiles(page)).toStrictEqual(
              getExpectedVisibleFiles(model)
            );

            checkPage(page, model);
          }
        }
      ),
      { numRuns: getNumRuns(1000) }
    );
  }
);
