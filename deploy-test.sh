
#!/bin/bash
set -e

echo "=== DEPLOIEMENT STACKMONSTERS TEST ==="

DEPLOY_URL=$(vercel deploy --yes --no-clipboard)

echo ""
echo "=== MISE A JOUR DE L'URL FIXE ==="

vercel alias set "$DEPLOY_URL" stackmonsters-test.vercel.app

echo ""
echo "=== DEPLOIEMENT TERMINE ==="
echo "https://stackmonsters-test.vercel.app"
