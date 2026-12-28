# No credential here. The provider reads the owner's AWS IAM Identity Center session from the environment
# (aws sso login --profile pos-saas, then AWS_PROFILE=pos-saas). CI never configures it: it only validates.
provider "aws" {
  region = var.aws_region

  # Every resource carries these tags; Cost Explorer groups the bill by them to measure the cost per business.
  default_tags {
    tags = {
      Project     = "pos-saas"
      Environment = var.environment
      ManagedBy   = "terraform"
    }
  }
}
