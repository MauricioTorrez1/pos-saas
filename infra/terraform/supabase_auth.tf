# Supabase Auth signs in the people of the panel in production (ADR 0115, AUTH-01; details in ADR 0118).
# Sign-up is by invitation only, so every password is set by a flow the panel controls.
#
# Not declared here, because the provider has no resource for it: the ES256 signing key. The owner turns it on
# once with scripts/Enable-SupabaseEs256Key.ps1 (docs/despliegue-en-la-nube.md, step 15).

locals {
  # The iss claim of every access token and the base of its JWKS (ADR 0115, update of 2026-12-21).
  supabase_auth_issuer = "https://${supabase_project.main.id}.supabase.co/auth/v1"

  # The panel in production, when it exists (its run.app address or panel_url, web.tf), plus the panel in local
  # development. Supabase only redirects (invitation, password reset, e-mail change) to an address on this list.
  auth_local_panel_url = "http://localhost:3000"
  auth_site_url        = local.panel_public_url != "" ? local.panel_public_url : local.auth_local_panel_url
  auth_redirect_urls = compact([
    local.panel_public_url != "" ? "${local.panel_public_url}/**" : "",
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

    # The panel signs people in from its server, so it forwards the visitor's IP in Sb-Forwarded-For; Supabase
    # honours it only with a secret key (AUTH-04, ADR 0122). Without this every visitor shares the panel's IP limit.
    security_sb_forwarded_for_enabled = true

    # The links of these e-mails go to the panel with a token_hash, not to Supabase with tokens in the URL
    # fragment: the panel trades the token on its server after a click, so mail scanners cannot spend it
    # (AUTH-04, ADR 0122).
    mailer_subjects_recovery          = "Elige una contraseña nueva"
    mailer_templates_recovery_content = local.auth_recovery_email
    mailer_subjects_invite            = "Te invitaron al panel del negocio"
    mailer_templates_invite_content   = local.auth_invite_email
  }

  auth_recovery_email = <<-HTML
    <p>Hola:</p>
    <p>Pediste elegir una contraseña nueva para el panel. Abre este enlace y sigue los pasos:</p>
    <p><a href="{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=recovery">Elegir contraseña nueva</a></p>
    <p>El enlace sirve una sola vez. Si no lo pediste, ignora este correo: tu contraseña no cambia.</p>
  HTML

  auth_invite_email = <<-HTML
    <p>Hola:</p>
    <p>Te invitaron al panel del negocio. Abre este enlace para elegir tu contraseña:</p>
    <p><a href="{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=invite">Aceptar la invitación</a></p>
    <p>El enlace sirve una sola vez. Si no esperabas esta invitación, ignora este correo.</p>
  HTML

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

  # Cloudflare Turnstile (ADR 0115). It stays off until the panel shows the widget, that is, until the panel has
  # its site key (web.tf, ADR 0130): turned on earlier, Supabase would reject every sign-in.
  auth_captcha_settings = var.turnstile_secret_key != "" && var.panel_turnstile_site_key != "" ? {
    security_captcha_enabled  = true
    security_captcha_provider = "turnstile"
    security_captcha_secret   = var.turnstile_secret_key
  } : {}
}

# One settings resource per project: the provider keys it by the project ref, so the Data API lives here too.
resource "supabase_settings" "auth" {
  project_ref = supabase_project.main.id

  # The Data API (PostgREST) exposes no schema (ADR 0129). Nothing in this system uses it: the register and the panel
  # talk to the core, and Supabase Auth does not need it. The provider has no switch for "Enable Data API", so this
  # points PostgREST at the placeholder schema the dashboard itself writes when that switch is off. The schema does
  # not exist, so no table is reachable whatever the grants; migration V36 also revokes every grant of the API roles.
  api = jsonencode({
    db_schema = "pg_pgrst_no_exposed_schemas"
  })

  # A sensitive variable inside makes the whole value sensitive, so the plan shows "(sensitive value)" once the
  # SMTP key or the Turnstile secret is set. Review those changes with `terraform show -json` if needed.
  auth = jsonencode(merge(
    local.auth_base_settings,
    local.auth_smtp_settings,
    local.auth_captcha_settings,
  ))
}
