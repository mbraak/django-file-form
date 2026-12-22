import autoInitFileForms from "./auto_init_file_forms.ts";
import initFormSet from "./init_form_set.ts";
import initUploadFields from "./init_upload_fields.ts";

// The detail of the addUpload, removeUpload and uploadComplete events is public
// API. Exporting the type keeps its names in the bundle (see the entry option of
// babel-plugin-prefix-private-members).
export type { UploadEventDetail } from "./file_field.ts";

declare global {
  interface Window {
    autoInitFileForms: typeof autoInitFileForms;
    initFormSet: typeof initFormSet;
    initUploadFields: typeof initUploadFields;
  }
}

window.autoInitFileForms = autoInitFileForms;
window.initFormSet = initFormSet;
window.initUploadFields = initUploadFields;
