import { MAX_IMPORT_PHOTOS } from '../shared/photo-limits';

export function photoError(error: unknown): string {
  const code = error instanceof Error ? error.message : '';
  if (code === 'photos_not_configured') return 'Google Photos or private storage is not configured for this deployment.';
  if (code === 'active_import') return 'Finish or cancel the current Google Photos selection before starting another.';
  if (code === 'import_in_progress') return 'An import is already running. Wait a moment and refresh the photo library.';
  if (code === 'google_reconnect_required') return 'Google authorization expired or was revoked. Reconnect Google Photos to continue.';
  if (code === 'google_connection_unavailable') return 'Sabio could not read the saved Google connection. Reconnect Google Photos.';
  if (code === 'google_refresh_unavailable') return 'Google could not refresh access right now. Retry in a moment; reconnect only if Google reports the grant is invalid.';
  if (code === 'google_photos_api_unavailable') return 'Google Photos rejected the Picker request. Confirm the Photos Picker API is enabled in the same Cloud project as this OAuth client and that the read-only Picker scope is configured.';
  if (code === 'google_photos_account_unavailable') return 'This Google account does not have an active Google Photos account for Picker access.';
  if (code === 'picker_rate_limited') return 'Google Photos is limiting Picker sessions. Wait before trying again.';
  if (code === 'google_picker_response_invalid') return 'Google Photos returned an unexpected Picker response. Confirm the correct Photos Picker API is enabled for this OAuth project.';
  if (code === 'google_picker_network_unavailable') return 'Sabio could not reach Google Photos to create a Picker session. Check the connection and retry.';
  if (code === 'picker_session_storage_failed') return 'Google created a Picker session, but Sabio could not save it. Refresh the library and retry.';
  const pickerHttpError = /^google_picker_http_(\d{3})$/.exec(code);
  if (pickerHttpError) return `Google Photos rejected the Picker session request (HTTP ${pickerHttpError[1]}). Check the API and OAuth project settings.`;
  if (code === 'picker_session_unavailable') return 'Google authorization worked, but Google Photos could not create a Picker session. Retry; if it continues, check the Photos Picker API configuration.';
  if (code === 'too_many_photos' || code === 'import_photo_limit') return `Select no more than ${MAX_IMPORT_PHOTOS} photos in one import.`;
  if (code === 'rate_limited') return 'Sabio is temporarily limiting admin requests. Wait a minute, then try again.';
  if (code === 'unsupported_media') return 'The selection includes a video or unsupported image. Select still photos only.';
  if (code === 'photo_count_limit') return 'The private library has reached its photo limit. Remove photos before importing more.';
  if (code === 'storage_limit') return 'The configured private storage limit would be exceeded.';
  if (code === 'import_size_limit') return 'This selection exceeds the 50 MiB import limit. Photos already copied are saved. Cancel this import and select fewer photos.';
  if (code === 'selection_pending') return 'Finish selecting photos in Google Photos, then try again.';
  if (code === 'import_not_found') return 'This selection expired. Start a new Google Photos selection.';
  return 'The private photo request failed. Check the connection and retry.';
}
