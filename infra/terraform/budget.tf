# The plan is to spend nothing. A budget does not cap spending, but it e-mails the billing admins as soon as
# anything is charged, so a free-tier overrun is noticed in days instead of at the end of the month.
resource "google_billing_budget" "zero_spend" {
  count = var.billing_account_id == "" ? 0 : 1

  billing_account = var.billing_account_id
  display_name    = "pos-saas: any spend"

  budget_filter {
    projects = ["projects/${data.google_project.current.number}"]
  }

  # No currency: the amount is in the currency of the billing account (MXN for a Mexican account). Naming one that
  # differs from the account's makes Google reject the budget.
  amount {
    specified_amount {
      units = tostring(var.budget_alert_amount)
    }
  }

  threshold_rules {
    threshold_percent = 0.01
  }

  threshold_rules {
    threshold_percent = 1.0
  }

  # The Billing Budgets API must be on in this project, which bills its quota (providers.tf).
  depends_on = [google_project_service.required]
}

data "google_project" "current" {
  project_id = var.gcp_project_id
}
