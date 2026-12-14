# Budget Vault local demo server.
#
#   ruby dev/server.rb            # then open http://localhost:8787
#   ruby dev/server.rb --reset    # start with an empty mock database
#   PORT=9000 MOCK_DB=/tmp/x.json ruby dev/server.rb   # another port and database file
#                                                       # (the click-through test uses this)
#
# Serves the app and imitates the small part of Supabase it uses (email-code
# sign-in and the encrypted `vaults` table), so you can try everything without
# creating any accounts. Sign-in codes are printed in this terminal instead of
# being emailed. For local testing only - never expose this server publicly.
#
# Uses only Ruby's standard library (macOS ships Ruby).

require 'webrick'
require 'json'
require 'securerandom'
require 'uri'
require 'time'
require 'base64'
require 'digest'

ROOT = File.expand_path('..', __dir__)
APP_DIR = File.join(ROOT, 'app')
TESTS_DIR = File.join(ROOT, 'tests')
DB_FILE = ENV['MOCK_DB'] || File.join(__dir__, '.mock-db.json')
PORT = (ENV['PORT'] || 8787).to_i
API_KEY = 'sb_publishable_local-dev-only'

File.delete(DB_FILE) if ARGV.include?('--reset') && File.exist?(DB_FILE)

class MockStore
  attr_reader :db

  def initialize(path)
    @path = path
    @db = File.exist?(path) ? JSON.parse(File.read(path)) : {}
    %w[users vaults sessions refresh].each { |k| @db[k] ||= {} }
    @otps = {}
    @lock = Mutex.new
  end

  def synchronize(&block)
    @lock.synchronize(&block)
  end

  def save!
    File.write(@path, JSON.pretty_generate(@db))
  end

  attr_reader :otps
end

STORE = MockStore.new(DB_FILE)

def json(res, status, body)
  res.status = status
  res['Content-Type'] = 'application/json'
  res['Cache-Control'] = 'no-store'
  res.body = body.nil? ? '' : JSON.generate(body)
end

def auth_error(res, status, code, msg)
  json(res, status, { 'code' => status, 'error_code' => code, 'msg' => msg })
end

def parse_body(req)
  return {} if req.body.nil? || req.body.empty?
  JSON.parse(req.body)
rescue JSON::ParserError
  {}
end

def query(req)
  URI.decode_www_form(req.query_string || '').to_h
end

def bearer_user(req)
  header = req['Authorization'].to_s
  return nil unless header.start_with?('Bearer ')
  session = STORE.db['sessions'][header.sub('Bearer ', '')]
  return :expired if session && session['exp'] < Time.now.to_i
  session && session['user_id']
end

def new_session(user)
  access = SecureRandom.hex(32)
  refresh = SecureRandom.hex(24)
  exp = Time.now.to_i + 3600
  STORE.db['sessions'][access] = { 'user_id' => user['id'], 'exp' => exp }
  STORE.db['refresh'][refresh] = user['id']
  STORE.save!
  {
    'access_token' => access, 'token_type' => 'bearer', 'expires_in' => 3600, 'expires_at' => exp,
    'refresh_token' => refresh, 'user' => { 'id' => user['id'], 'email' => user['email'], 'aud' => 'authenticated' }
  }
end

# ---------- /auth/v1 ----------

def handle_auth(req, res)
  path = req.path.sub(%r{^/auth/v1}, '')
  # Email links are opened directly in the browser, so they carry no API key.
  link_click = req.request_method == 'GET' && path == '/verify'
  return auth_error(res, 401, 'no_api_key', 'Invalid API key') unless link_click || req['apikey'] == API_KEY
  body = parse_body(req)
  STORE.synchronize do
    case [req.request_method, path]
    when %w[POST /otp]
      email = body['email'].to_s.strip.downcase
      return auth_error(res, 400, 'validation_failed', 'Unable to validate email address: invalid format') unless email =~ /\A[^\s@]+@[^\s@]+\.[^\s@]+\z/
      last = STORE.otps[email]
      if last && Time.now.to_i - last['sent'] < 60
        wait = 60 - (Time.now.to_i - last['sent'])
        return auth_error(res, 429, 'over_email_send_rate_limit', "For security purposes, you can only request this after #{wait} seconds.")
      end
      code = format('%06d', SecureRandom.random_number(1_000_000))
      link_token = SecureRandom.hex(16)
      redirect_to = query(req)['redirect_to'].to_s
      STORE.otps[email] = {
        'code' => code, 'link_token' => link_token, 'challenge' => body['code_challenge'].to_s,
        'redirect_to' => redirect_to, 'sent' => Time.now.to_i, 'exp' => Time.now.to_i + 600, 'tries' => 0
      }
      link = "http://localhost:#{PORT}/auth/v1/verify?token=#{link_token}&type=magiclink&redirect_to=#{URI.encode_www_form_component(redirect_to)}"
      $stdout.puts "\n  ✉️  [mock email] Sign-in code for #{email}: #{code}\n      or open: #{link}\n\n"
      $stdout.flush
      # Local demo only: hand the code and link back so the app can show them.
      # Real Supabase never does this - they only go to the inbox.
      json(res, 200, { 'dev_code' => code, 'dev_link' => link })
    when %w[GET /verify]
      # The link in the email: on success, redirect back to the app with a one-time
      # PKCE code that only the browser holding the verifier can exchange.
      q = query(req)
      email, otp = STORE.otps.find { |_, o| o['link_token'] == q['token'].to_s }
      target = otp ? otp['redirect_to'] : q['redirect_to'].to_s
      target = "http://localhost:#{PORT}/" if target.empty?
      if otp.nil? || otp['exp'] < Time.now.to_i
        res.status = 303
        res['Location'] = "#{target}#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired"
        return
      end
      STORE.otps.delete(email)
      user = STORE.db['users'][email] ||= { 'id' => SecureRandom.uuid, 'email' => email }
      auth_code = SecureRandom.uuid
      STORE.db['flows'] ||= {}
      STORE.db['flows'][auth_code] = { 'user_id' => user['id'], 'challenge' => otp['challenge'], 'exp' => Time.now.to_i + 300 }
      STORE.save!
      res.status = 303
      res['Location'] = "#{target}#{target.include?('?') ? '&' : '?'}code=#{auth_code}"
    when %w[POST /token]
      grant = query(req)['grant_type']
      if grant == 'pkce'
        flow = (STORE.db['flows'] || {}).delete(body['auth_code'].to_s)
        STORE.save!
        return auth_error(res, 404, 'flow_state_not_found', 'invalid flow state, no valid flow state found') unless flow && flow['exp'] >= Time.now.to_i
        expected = Base64.urlsafe_encode64(Digest::SHA256.digest(body['code_verifier'].to_s), padding: false)
        return auth_error(res, 403, 'bad_code_verifier', 'code challenge does not match previously saved code verifier') unless expected == flow['challenge']
        user = STORE.db['users'].values.find { |u| u['id'] == flow['user_id'] }
        return json(res, 200, new_session(user))
      end
      return auth_error(res, 400, 'unsupported_grant_type', 'unsupported grant type') unless grant == 'refresh_token'
      user_id = STORE.db['refresh'].delete(body['refresh_token'].to_s)
      user = user_id && STORE.db['users'].values.find { |u| u['id'] == user_id }
      return auth_error(res, 400, 'refresh_token_not_found', 'Invalid Refresh Token: Refresh Token Not Found') unless user
      json(res, 200, new_session(user))
    when %w[POST /verify]
      email = body['email'].to_s.strip.downcase
      otp = STORE.otps[email]
      if otp.nil? || otp['exp'] < Time.now.to_i || otp['tries'] >= 5 || body['type'] != 'email'
        return auth_error(res, 403, 'otp_expired', 'Token has expired or is invalid')
      end
      unless body['token'].to_s == otp['code']
        otp['tries'] += 1
        return auth_error(res, 403, 'otp_expired', 'Token has expired or is invalid')
      end
      STORE.otps.delete(email)
      user = STORE.db['users'][email] ||= { 'id' => SecureRandom.uuid, 'email' => email }
      json(res, 200, new_session(user))
    when %w[POST /logout]
      user_id = bearer_user(req)
      return auth_error(res, 401, 'bad_jwt', 'invalid JWT') unless user_id.is_a?(String)
      token = req['Authorization'].sub('Bearer ', '')
      if query(req)['scope'] == 'global'
        STORE.db['sessions'].delete_if { |_, s| s['user_id'] == user_id }
        STORE.db['refresh'].delete_if { |_, uid| uid == user_id }
      else
        STORE.db['sessions'].delete(token)
      end
      STORE.save!
      json(res, 204, nil)
    when %w[GET /user]
      user_id = bearer_user(req)
      user = user_id.is_a?(String) && STORE.db['users'].values.find { |u| u['id'] == user_id }
      return auth_error(res, 401, 'bad_jwt', 'invalid JWT') unless user
      json(res, 200, user)
    else
      auth_error(res, 404, 'not_found', 'Not found')
    end
  end
end

# ---------- /rest/v1 (imitates PostgREST + the RLS policies in supabase/setup.sql) ----------

VAULT_FIELDS = %w[kdf wrapped_key recovery_wrapped_key ciphertext version].freeze

def pg_error(res, status, code, message)
  json(res, status, { 'code' => code, 'details' => nil, 'hint' => nil, 'message' => message })
end

def valid_vault?(row)
  row['kdf'].is_a?(Hash) &&
    row['wrapped_key'].is_a?(String) && row['wrapped_key'].length.between?(40, 200) &&
    row['recovery_wrapped_key'].is_a?(String) && row['recovery_wrapped_key'].length.between?(40, 200) &&
    row['ciphertext'].is_a?(String) && row['ciphertext'].length <= 20_000_000
end

def handle_rest(req, res)
  return pg_error(res, 401, 'PGRST301', 'No API key found in request') unless req['apikey'] == API_KEY
  user_id = bearer_user(req)
  return pg_error(res, 401, 'PGRST303', 'JWT expired') if user_id == :expired
  if req['Authorization'] && user_id.nil?
    return pg_error(res, 401, 'PGRST301', 'JWT could not be decoded')
  end
  return pg_error(res, 403, '42501', 'permission denied for table vaults') unless user_id

  path = req.path.sub(%r{^/rest/v1}, '')
  q = query(req)
  filter_user = q['user_id'].to_s.sub(/\Aeq\./, '')
  STORE.synchronize do
    vaults = STORE.db['vaults']
    case [req.request_method, path]
    when %w[GET /vaults]
      row = vaults[user_id]
      visible = row && (filter_user.empty? || filter_user == user_id)
      columns = q["select"].to_s.split(",").map(&:strip)
      row = row.slice(*columns) if visible && !columns.empty? && !columns.include?("*")
      json(res, 200, visible ? [row] : [])
    when %w[POST /vaults]
      row = parse_body(req)
      return pg_error(res, 403, '42501', 'new row violates row-level security policy for table "vaults"') unless row['user_id'] == user_id
      return pg_error(res, 409, '23505', 'duplicate key value violates unique constraint "vaults_pkey"') if vaults[user_id]
      return pg_error(res, 400, '23514', 'new row violates a check constraint') unless valid_vault?(row)
      record = row.select { |k, _| VAULT_FIELDS.include?(k) }
      record['user_id'] = user_id
      record['version'] = 1
      record['updated_at'] = Time.now.utc.iso8601(6)
      vaults[user_id] = record
      STORE.save!
      json(res, 201, [record])
    when %w[PATCH /vaults]
      row = vaults[user_id]
      expected = q['version'].to_s.sub(/\Aeq\./, '')
      saved_at = q['updated_at'] && q['updated_at'].sub(/\Aeq\./, '')
      unless row && filter_user == user_id && row['version'].to_s == expected && (saved_at.nil? || saved_at == row['updated_at'])
        return json(res, 200, [])
      end
      patch = parse_body(req).select { |k, _| VAULT_FIELDS.include?(k) }
      return pg_error(res, 400, 'P0001', 'version must increase by exactly 1') unless patch['version'] == row['version'] + 1
      updated = row.merge(patch)
      return pg_error(res, 400, '23514', 'new row violates a check constraint') unless valid_vault?(updated)
      updated['updated_at'] = Time.now.utc.iso8601(6)
      vaults[user_id] = updated
      STORE.save!
      json(res, 200, [updated])
    when %w[DELETE /vaults]
      vaults.delete(user_id) if filter_user == user_id
      STORE.save!
      json(res, 204, nil)
    when %w[POST /rpc/delete_my_account]
      email, = STORE.db['users'].find { |_, u| u['id'] == user_id }
      STORE.db['users'].delete(email) if email
      vaults.delete(user_id)
      STORE.db['sessions'].delete_if { |_, s| s['user_id'] == user_id }
      STORE.db['refresh'].delete_if { |_, uid| uid == user_id }
      STORE.save!
      json(res, 204, nil)
    else
      pg_error(res, 404, 'PGRST202', 'Not found')
    end
  end
end

class ApiServlet < WEBrick::HTTPServlet::AbstractServlet
  def initialize(server, handler)
    super(server)
    @handler = handler
  end

  %w[GET POST PATCH DELETE PUT].each do |verb|
    define_method("do_#{verb}") { |req, res| @handler.call(req, res) }
  end
end

# Serves the app, swapping in a local config and opening the CSP to this origin.
class AppServlet < WEBrick::HTTPServlet::AbstractServlet
  def initialize(server)
    super(server)
    @files = WEBrick::HTTPServlet::FileHandler.new(server, APP_DIR)
  end

  def do_GET(req, res)
    case req.path
    when '/', '/index.html'
      res['Content-Type'] = 'text/html; charset=utf-8'
      res['Cache-Control'] = 'no-store'
      res.body = File.read(File.join(APP_DIR, 'index.html')).gsub('__SUPABASE_ORIGIN__', '')
    when '/config.js'
      res['Content-Type'] = 'text/javascript; charset=utf-8'
      res['Cache-Control'] = 'no-store'
      res.body = "export default Object.freeze({ supabaseUrl: globalThis.location.origin, supabasePublishableKey: '#{API_KEY}', dev: true });\n"
    else
      @files.do_GET(req, res)
      res['Cache-Control'] = 'no-store'
    end
  end
end

mime = WEBrick::HTTPUtils::DefaultMimeTypes.merge(
  'js' => 'text/javascript', 'mjs' => 'text/javascript', 'webmanifest' => 'application/manifest+json', 'svg' => 'image/svg+xml'
)
server = WEBrick::HTTPServer.new(
  Port: PORT, BindAddress: '127.0.0.1', MimeTypes: mime,
  AccessLog: [], Logger: WEBrick::Log.new($stderr, WEBrick::Log::WARN)
)
server.mount('/auth/v1', ApiServlet, method(:handle_auth))
server.mount('/rest/v1', ApiServlet, method(:handle_rest))
server.mount_proc('/tests') do |req, res|
  WEBrick::HTTPServlet::FileHandler.new(server, TESTS_DIR).service(req, res)
  res['Cache-Control'] = 'no-store' # always run the newest tests
end
server.mount_proc('/app') do |req, res| # the app modules the tests import
  WEBrick::HTTPServlet::FileHandler.new(server, APP_DIR).service(req, res)
  res['Cache-Control'] = 'no-store'
end
server.mount('/', AppServlet)
trap('INT') { server.shutdown }
trap('TERM') { server.shutdown }

puts "\n  Budget Vault local demo: http://localhost:#{PORT}"
puts "  Unit tests:              http://localhost:#{PORT}/tests/"
puts '  Sign-in codes will be printed here. Press Ctrl+C to stop.'
$stdout.flush
server.start
