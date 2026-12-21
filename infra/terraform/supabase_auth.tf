# Supabase Auth signs in the people of the panel in production (ADR 0115, AUTH-01; details in ADR 0118).
# Sign-up is by invitation only, so every password is set by a flow the panel controls.
#
# Not declared here, because the provider has no resource for it: the ES256 signing key. The owner turns it on
# once with scripts/Enable-SupabaseEs256Key.ps1 (docs/despliegue-en-la-nube.md, step 15).

locals {
  # The iss claim of every access token and the base of its JWKS (ADR 0115, update of 2026-12-21).
  supabase_auth_issuer = "https://${supabase_project.main.id}.supabase.co/auth/v1"

  # The panel in production, when it exists, plus the panel in local development. Supabase only redirects
  # (invitation, password reset, e-mail change) to an address on this list.
  auth_local_panel_url = "http://localhost:3000"
  auth_site_url        = var.panel_url != "" ? var.panel_url : local.auth_local_panel_url
  auth_redirect_urls = compact([
    var.panel_url != "" ? "${var.panel_url}/**" : "",
    "${local.auth_local_panel_url}/**",
  ])

  # The strongest policy Supabase offers: lowercase, uppercase, digits and symbols, each one required.
  # The value is one of the exact strings of the Management API enum (UpdateAuthConfigBody).
  auth_password_characters = "abcdefghijklmnopqrstuvwxyz:ABCDEFGHIJKLMNOPQRSTUVWXYZ:0123456789:!@#$%^&*()_+-=[]{};'\\\\:\"|<>?,./`~"

  auth_base_settings = {
    site_url       = local.auth_site_url
    uri_allow_list = join(",", local.auth_redirect_urls)

    # Accounts only by invitation; e-mail is the only way in and must be confirmed.
    disable_signup                     = true
    external_email_enabled             = true
    mailer_autoconfirm                 = false
    mailer_secure_email_change_enabled = true
    external_phone_enabled             = false
    external_anonymous_users_enabled   = false

    password_min_length                               = 12
    password_required_characters                      = local.auth_password_characters
    security_update_password_require_reauthentication = true

    # TOTP is on; the core requires aal2 from an owner (ADR 0115).
    mfa_totp_enroll_enabled  = true
    mfa_totp_verify_enabled  = true
    mfa_max_enrolled_factors = 10

    # Access tokens live 10 minutes; a refresh token works once, with the default 10 s reuse interval.
    jwt_exp                               = 600
    refresh_token_rotation_enabled        = true
    security_refresh_token_reuse_interval = 10

    # The hook puts tenant_id and user_role in every token (V32, AUTH-02). The function must exist before this is
    # applied, so the Deploy that runs V32 goes first (docs/despliegue-en-la-nube.md, step 15).
    hook_custom_access_token_enabled = true
    hook_custom_access_token_uri     = "pg-functions://postgres/public/custom_access_token_hook"
  }

  # Resend over SMTP (ADR 0115), only once the owner gives the key and a sender of the verified domain.
  # Without them Supabase keeps its built-in mailer, which only reaches the project team: fine before AUTH-05.
  auth_smtp_settings = var.resend_smtp_api_key != "" && var.auth_email_sender != "" ? {
    smtp_host          = "smtp.resend.com"
    smtp_port          = "465"
    smtp_user          = "resend"
    smtp_pass          = var.resend_smtp_api_key
    smtp_admin_email   = var.auth_email_sender
    smtp_sender_name   = var.auth_email_sender_name
    smtp_max_frequency = 60
  } : {}

  # Cloudflare Turnstile (ADR 0115). It stays off until the panel sends a captcha token (AUTH-04): turned on
  # earlier, Supabase would reject every sign-in.
  auth_captcha_settings = var.turnstile_secret_key != "" ? {
    security_captcha_enabled  = true
    security_captcha_provider = "turnstile"
    security_captcha_secret   = var.turnstile_secret_key
  } : {}
}

resource "supabase_settings" "auth" {
  project_ref = supabase_project.main.id

  # A sensitive variable inside makes the whole value sensitive, so the plan shows "(sensitive value)" once the
  # SMTP key or the Turnstile secret is set. Review those changes with `terraform show -json` if needed.
  auth = jsonencode(merge(
    local.auth_base_settings,
    local.auth_smtp_settings,
    local.auth_captcha_settings,
  ))
}
