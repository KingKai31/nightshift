# shared: make before/after TerraGoat module dirs. Needs $TG (terragoat clone).
mk() { rm -rf "$1"; cp -r "$TG/terraform/aws" "$1"; sed -i -E 's/type(\s*)=(\s*)"(string|list|map)"/type\1=\2\3/' "$1"/*.tf; }
add_logging() { cat >> "$1/s3.tf" <<'X'

resource "aws_s3_bucket_logging" "data" {
  bucket        = aws_s3_bucket.data.id
  target_bucket = aws_s3_bucket.logs.id
  target_prefix = "log/data/"
}
X
}
