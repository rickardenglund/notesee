PORT ?= 8000
LOCAL_SCORES_DIR ?= local-scores

.PHONY: serve
serve:
	@set -e; \
	mkdir -p "$(LOCAL_SCORES_DIR)"; \
	tls_dir=$$(mktemp -d); \
	trap 'rm -f "$$tls_dir/cert.pem" "$$tls_dir/key.pem"; rmdir "$$tls_dir"' EXIT; \
	trap 'exit 130' INT; \
	trap 'exit 143' TERM; \
	openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 \
		-noenc -days 1 -subj '/CN=localhost' \
		-addext 'subjectAltName=DNS:localhost,IP:127.0.0.1' \
		-keyout "$$tls_dir/key.pem" -out "$$tls_dir/cert.pem"; \
	python3 -u serve.py $(PORT) "$(LOCAL_SCORES_DIR)" "$$tls_dir/cert.pem" "$$tls_dir/key.pem"
