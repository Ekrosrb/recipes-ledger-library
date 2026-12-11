terraform {
  required_version = ">= 1.9, < 2.0"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.12"
    }
    google-beta = {
      source  = "hashicorp/google-beta"
      version = "~> 8.12"
    }
  }

  # The bucket is given by setup.sh: terraform init -backend-config=bucket=<project>-tfstate
  backend "gcs" {
    prefix = "rl"
  }
}

# user_project_override and billing_project: budgets, Firebase and API keys are called with the
# admin's own login, so they need the project to bill the call to.
provider "google" {
  project               = var.project
  region                = var.region
  user_project_override = true
  billing_project       = var.project
}

provider "google-beta" {
  project               = var.project
  region                = var.region
  user_project_override = true
  billing_project       = var.project
}
