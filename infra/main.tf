# Everything inside the project. The project, its billing link and the state bucket are made by setup.sh
# first (Terraform needs them to start). Rules, indexes and the function are deployed by the Firebase CLI.

data "google_project" "this" {
  project_id = var.project
}

locals {
  # Never add the image scanning APIs (containerscanning, ondemandscanning): scanning is billed per image.
  apis = toset([
    "firebase.googleapis.com",
    "firestore.googleapis.com",
    "firebaserules.googleapis.com",
    "cloudfunctions.googleapis.com",
    "run.googleapis.com",
    "cloudbuild.googleapis.com",
    "artifactregistry.googleapis.com",
    "secretmanager.googleapis.com",
    "iam.googleapis.com",
    "iamcredentials.googleapis.com",
    "identitytoolkit.googleapis.com",
    "securetoken.googleapis.com",
    "apikeys.googleapis.com",
    "billingbudgets.googleapis.com",
    "firebaseinstallations.googleapis.com",
  ])

  # What the Android SDKs call with the API key.
  key_apis = [
    "identitytoolkit.googleapis.com",
    "securetoken.googleapis.com",
    "firestore.googleapis.com",
    "firebaseinstallations.googleapis.com",
  ]

  secrets = toset(["RL_KEK", "RL_UID_KEY"])

  function_roles = toset(["roles/datastore.user", "roles/firebaseauth.admin"])
}

resource "google_project_service" "api" {
  for_each = local.apis

  project            = var.project
  service            = each.key
  disable_on_destroy = false
}

# Firebase on the project. It can't be removed once added.
resource "google_firebase_project" "this" {
  provider = google-beta
  project  = var.project

  depends_on = [google_project_service.api]
}

# The only database, "(default)": the first database of a project has a free quota. Standard edition,
# no point-in-time recovery, no backups, no TTL policy (none of them is free). Terraform never deletes the data.
resource "google_firestore_database" "default" {
  project                           = var.project
  name                              = "(default)"
  location_id                       = var.region
  type                              = "FIRESTORE_NATIVE"
  database_edition                  = "STANDARD"
  point_in_time_recovery_enablement = "POINT_IN_TIME_RECOVERY_DISABLED"
  delete_protection_state           = "DELETE_PROTECTION_ENABLED"
  deletion_policy                   = "ABANDON"

  depends_on = [google_project_service.api, google_firebase_project.this]
}

# Turns Firebase Authentication on; without it Google refuses every sign-in. Terraform turns on the version "with
# Identity Platform": free up to 50,000 users a month, and it can't be removed again. No sign-in method is set here:
# the app signs in with custom tokens made by the function, and those need none.
# If Authentication is already on, setup.sh takes it over as it is.
resource "google_identity_platform_config" "auth" {
  project = var.project

  depends_on = [google_project_service.api, google_firebase_project.this]
}

# The key goes in the setup QR, so it is public by design. It is limited to the APIs the app needs.
# Not tied to an Android package or SHA-1, so debug builds and other signing keys work.
resource "google_apikeys_key" "android" {
  project      = var.project
  name         = "rl-android"
  display_name = "rl-android"

  restrictions {
    dynamic "api_targets" {
      for_each = local.key_apis

      content {
        service = api_targets.value
      }
    }
  }

  depends_on = [google_project_service.api]
}

# No SHA-1 on purpose.
resource "google_firebase_android_app" "recipe_ledger" {
  provider        = google-beta
  project         = var.project
  display_name    = "Recipe Ledger"
  package_name    = "org.ekros.recipeledger"
  api_key_id      = google_apikeys_key.android.uid
  deletion_policy = "ABANDON"

  depends_on = [google_firebase_project.this]
}

# Two empty containers. The values are made and added by setup.sh, so they are never in this state.
# Protected from deletion, except in teardown mode (uninstall.sh --keep-project, which removes only these two).
resource "google_secret_manager_secret" "secret" {
  for_each = local.secrets

  project             = var.project
  secret_id           = each.key
  version_destroy_ttl = "2592000s"
  deletion_protection = !var.teardown

  replication {
    auto {}
  }

  depends_on = [google_project_service.api]
}

# The account the function runs as. It has no keys, and never gets any.
resource "google_service_account" "rl_api" {
  project      = var.project
  account_id   = "rl-api"
  display_name = "Recipe Ledger function"

  depends_on = [google_project_service.api]
}

resource "google_project_iam_member" "function" {
  for_each = local.function_roles

  project = var.project
  role    = each.key
  member  = "serviceAccount:${google_service_account.rl_api.email}"
}

# The function makes sign-in tokens as itself.
resource "google_service_account_iam_member" "rl_api_token_creator" {
  service_account_id = google_service_account.rl_api.name
  role               = "roles/iam.serviceAccountTokenCreator"
  member             = "serviceAccount:${google_service_account.rl_api.email}"
}

resource "google_secret_manager_secret_iam_member" "function" {
  for_each = local.secrets

  project   = var.project
  secret_id = google_secret_manager_secret.secret[each.key].secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.rl_api.email}"
}

# A budget alert emails the billing admins at 50, 90 and 100 percent. It does not stop spending.
# The optional spend cap is not here: see setup.sh.
resource "google_billing_budget" "alert" {
  billing_account = var.billing_account
  display_name    = "Recipe Ledger ${var.project}"

  budget_filter {
    projects = ["projects/${data.google_project.this.number}"]
  }

  amount {
    specified_amount {
      currency_code = "USD"
      units         = tostring(var.budget_usd)
    }
  }

  threshold_rules {
    threshold_percent = 0.5
  }

  threshold_rules {
    threshold_percent = 0.9
  }

  threshold_rules {
    threshold_percent = 1.0
  }

  depends_on = [google_project_service.api]
}
