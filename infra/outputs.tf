output "project_number" {
  value = data.google_project.this.number
}

output "region" {
  value = var.region
}

output "app_id" {
  description = "Firebase app id of the Android app. Goes in the setup QR."
  value       = google_firebase_android_app.recipe_ledger.app_id
}

output "api_key" {
  description = "Public API key, restricted to four APIs. Goes in the setup QR."
  value       = google_apikeys_key.android.key_string
  sensitive   = true
}

output "sa_email" {
  value = google_service_account.rl_api.email
}
