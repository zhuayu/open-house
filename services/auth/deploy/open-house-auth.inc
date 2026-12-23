# Include only in the HTTPS server for api-pm.zakesi.com.
# Only this prefix is public. Never change the parent vhost allowlist.
location ^~ /open-house/auth/ {
    allow all;
    access_log off;
    client_max_body_size 16k;
    client_body_buffer_size 20k;
    proxy_buffering off;
    proxy_cache off;
    proxy_connect_timeout 2s;
    proxy_read_timeout 15s;
    proxy_set_header Host api-pm.zakesi.com;
    proxy_pass_request_headers off;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header Origin $http_origin;
    proxy_set_header Sec-Fetch-Site $http_sec_fetch_site;
    proxy_set_header Content-Type $http_content_type;
    proxy_set_header Cookie "oh_flow=$cookie_oh_flow";
    proxy_set_header Authorization $http_authorization;
    proxy_pass http://127.0.0.1:18491;
}
