# The AWS target of ADR 0168. A separate root from infra/terraform (Google Cloud, Supabase, R2): both live side by
# side during the migration, each with its own state, so nothing here can touch production on Google Cloud.
terraform {
  # 1.10 brings native locking in S3 (use_lockfile), so the remote state needs no DynamoDB table.
  required_version = ">= 1.10.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }

  # No backend block on purpose: state stays local until the owner copies backend.tf.example to backend.tf
  # (docs/migrar-a-aws.md, step 3). The state holds no password: RDS keeps the master one in Secrets Manager.
}
