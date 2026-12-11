variable "project" {
  description = "Project id. The project itself is made by setup.sh, not by Terraform."
  type        = string
}

variable "region" {
  description = "Where the data and the function live. Can't be changed later."
  type        = string
}

variable "billing_account" {
  description = "Billing account id of the project, like 0X0X0X-0X0X0X-0X0X0X."
  type        = string
}

variable "budget_usd" {
  description = "Budget alert, whole US dollars. An alert only: it does not stop spending."
  type        = number
  default     = 1

  validation {
    condition     = var.budget_usd >= 1 && floor(var.budget_usd) == var.budget_usd
    error_message = "budget_usd must be a whole number of at least 1."
  }
}

variable "teardown" {
  description = "Only for uninstall.sh --keep-project. Turns off the deletion protection of the two secrets, so it can remove them."
  type        = bool
  default     = false
}
