const { test, expect } = require('@playwright/test');

test.describe('Bingri — vérifications navigateur de la PWA', () => {
  test('affiche la connexion en français sans ouvrir de session ni proposer d’inscription publique', async ({ page }) => {
    await page.goto('/');

    await expect(page).toHaveTitle(/Bingri/);
    await expect(page.getByRole('heading', { name: 'Connexion à Bingri' })).toBeVisible();
    await expect(page.locator('#auth-gate')).toBeVisible();
    await expect(page.locator('#app-shell')).toBeHidden();
    await expect(page.locator('#login-email')).toHaveAttribute('type', 'email');
    await expect(page.locator('#login-email')).toHaveAttribute('required', '');
    await expect(page.locator('#login-password')).toHaveAttribute('required', '');
    await expect(page.locator('#password-form')).toBeHidden();
    await expect(page.locator('#reset-form')).toBeHidden();
    await expect(page.getByRole('button', { name: 'Mot de passe oublié ?' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Se connecter' })).toBeVisible();
    await expect(page.getByRole('button', { name: /créer un compte|s’inscrire/i })).toHaveCount(0);
  });

  test('lit toutes les pages et ignore les limites ponctuelles fournies par un appelant', async ({ page }) => {
    await page.goto('/');
    const result = await page.evaluate(async () => {
      const client = window.BingriSupabase.client;
      const originalRequest = client.request;
      const source = Array.from({ length: 1207 }, (_, index) => ({ id: `row-${index}` }));
      const requests = [];
      client.request = async path => {
        const params = new URL(path, window.location.href).searchParams;
        const offset = Number(params.get('offset'));
        const limit = Number(params.get('limit'));
        requests.push({ offset, limit });
        return source.slice(offset, offset + limit);
      };
      try {
        const rows = await client.selectAll('sales', {
          select: 'id', order: 'id.asc', limit: '1', offset: '900',
        }, 500);
        return { count: rows.length, first: rows[0].id, last: rows.at(-1).id, requests };
      } finally {
        client.request = originalRequest;
      }
    });

    expect(result.count).toBe(1207);
    expect(result.first).toBe('row-0');
    expect(result.last).toBe('row-1206');
    expect(result.requests).toEqual([
      { offset: 0, limit: 500 },
      { offset: 500, limit: 500 },
      { offset: 1000, limit: 500 },
    ]);
  });

  test('ne montre pas de graphique de ventes avec des valeurs fictives', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.sales-panel, .chart, #chart-period, #chart-total-value')).toHaveCount(0);
  });

  test('adapte la composition de connexion aux écrans larges et mobiles', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/');
    await expect(page.locator('.auth-story')).toBeVisible();
    const desktopColumns = await page.locator('.auth-layout').evaluate(element =>
      getComputedStyle(element).gridTemplateColumns.split(' ').length
    );
    expect(desktopColumns).toBe(2);

    await page.setViewportSize({ width: 390, height: 844 });
    const mobileColumns = await page.locator('.auth-layout').evaluate(element =>
      getComputedStyle(element).gridTemplateColumns.split(' ').length
    );
    const documentWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(mobileColumns).toBe(1);
    expect(documentWidth).toBe(390);
    await expect(page.locator('#login-form')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Se connecter' })).toBeVisible();
  });

  test('demande un lien de réinitialisation avec un retour local et un message non énumérant', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => {
      const client = window.BingriSupabase.client;
      client.request = async (path, options) => {
        window.passwordResetRequest = { path, options };
        return null;
      };
    });

    await page.locator('#login-email').fill(' Membre@exemple.test ');
    await page.getByRole('button', { name: 'Mot de passe oublié ?' }).click();
    await expect(page.locator('#reset-form')).toBeVisible();
    await expect(page.locator('#reset-email')).toHaveValue('Membre@exemple.test');
    await page.getByRole('button', { name: 'Envoyer le lien' }).click();
    await expect(page.locator('#reset-status')).toHaveText(/Si cette adresse correspond à un compte/);

    const request = await page.evaluate(() => window.passwordResetRequest);
    const redirectTo = new URLSearchParams(request.path.split('?')[1]).get('redirect_to');
    expect(request.path).toMatch(/^\/auth\/v1\/recover\?/);
    expect(request.options.method).toBe('POST');
    expect(request.options.body).toEqual({ email: 'membre@exemple.test' });
    expect(redirectTo).toBe(`${new URL(page.url()).origin}${new URL(page.url()).pathname}`);

    await page.evaluate(() => {
      window.BingriSupabase.client.request = async () => {
        throw Object.assign(new Error('email rate limit'), { status: 429, code: 'rate_limited' });
      };
    });
    await page.getByRole('button', { name: 'Envoyer le lien' }).click();
    await expect(page.locator('#reset-status')).toHaveText('Impossible d’envoyer le lien pour le moment. Réessaie plus tard.');
    await expect(page.locator('#reset-status')).not.toContainText('rate limit');
  });

  test('reconnaît un lien recovery comme réinitialisation, pas comme invitation', async ({ page }) => {
    await page.route(/\/auth\/v1\/user$/, route => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ id: 'recovery-user', email: 'membre@exemple.test' }),
    }));
    await page.route(/\/rest\/v1\/profiles(?:\?.*)?$/, route => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([{
        id: 'recovery-user', email: 'membre@exemple.test', full_name: 'Membre',
        role: 'employee', is_active: true,
      }]),
    }));

    await page.goto('/#access_token=test-token&refresh_token=test-refresh&type=recovery');
    await expect(page.locator('#password-form')).toBeVisible();
    await expect(page.locator('#auth-title')).toHaveText('Réinitialiser le mot de passe');
    await expect(page.locator('#password-submit')).toHaveText('Enregistrer le mot de passe');
    await expect(page.locator('#login-form')).toBeHidden();

    await page.evaluate(() => {
      const client = window.BingriSupabase.client;
      const user = { id: 'recovery-user', email: 'membre@exemple.test' };
      client.setPassword = async password => { window.updatedPassword = password; };
      client.currentUser = async () => user;
      client.select = async table => table === 'profiles'
        ? [{ id: user.id, email: user.email, full_name: 'Membre', role: 'employee', is_active: true }]
        : table === 'company_settings'
          ? [{ id: 1, company_name: 'Bingri', currency_label: 'FCFA' }]
          : [];
      const originalRequest = client.request.bind(client);
      client.request = async (path, options) => {
        window.authFunctionCalls = [...(window.authFunctionCalls || []), path];
        return originalRequest(path, options);
      };
    });
    await page.locator('#password-new').fill('NouveauMotDePasse123!');
    await page.locator('#password-confirm').fill('NouveauMotDePasse123!');
    await page.locator('#password-submit').click();
    await expect(page.locator('#app-shell')).toBeVisible();

    const completion = await page.evaluate(() => ({
      password: window.updatedPassword,
      invitationCalls: (window.authFunctionCalls || []).filter(path => path.includes('/functions/v1/accept-invitation')),
    }));
    expect(completion.password).toBe('NouveauMotDePasse123!');
    expect(completion.invitationCalls).toEqual([]);
  });

  test('signale un callback recovery expiré sans exposer le détail du fournisseur', async ({ page }) => {
    await page.goto('/#error=access_denied&error_code=otp_expired&error_description=Email+link+expired&type=recovery');
    await expect(page.locator('#config-message')).toBeVisible();
    await expect(page.locator('#config-message')).toHaveText('Ce lien de réinitialisation est invalide ou expiré. Demande un nouveau lien.');
    await expect(page.locator('#config-message')).not.toContainText('otp_expired');
  });

  test('limite le cache hors ligne à un profil récent et à l’utilisateur de la session', async ({ page }) => {
    await page.goto('/');
    const result = await page.evaluate(() => {
      const userId = 'offline-user';
      const payload = btoa(JSON.stringify({ sub: userId })).replaceAll('=', '').replaceAll('+', '-').replaceAll('/', '_');
      window.BingriSupabase.client.saveSession({
        access_token: `e30.${payload}.signature`, refresh_token: 'refresh-token', expires_at: 0,
      });
      const profile = {
        id: userId, role: 'employee', is_active: true,
        lastVerifiedAt: new Date().toISOString(),
      };
      localStorage.setItem(PROFILE_CACHE_KEY, JSON.stringify(profile));
      const freshProfile = readVerifiedProfileCache();

      localStorage.setItem(PROFILE_CACHE_KEY, JSON.stringify({ ...profile, id: 'other-user' }));
      const mismatchedProfile = readVerifiedProfileCache();

      localStorage.setItem(PROFILE_CACHE_KEY, JSON.stringify({
        ...profile, lastVerifiedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString(),
      }));
      const expiredProfile = readVerifiedProfileCache();
      return { fresh: freshProfile?.id || null, mismatched: mismatchedProfile, expired: expiredProfile };
    });

    expect(result).toEqual({ fresh: 'offline-user', mismatched: null, expired: null });
  });

  test('affiche une notification de sauvegarde accessible et dismissible', async ({ page }) => {
    await page.goto('/');
    await page.locator('#app-shell').evaluate(element => { element.hidden = false; });
    await page.evaluate(() => showAppAlert('Client créé sur le serveur.', 'success'));

    const notification = page.locator('#app-alert');
    await expect(notification).toBeVisible();
    await expect(notification).toHaveAttribute('aria-live', 'polite');
    await expect(notification.locator('.app-alert-message')).toHaveText('Client créé sur le serveur.');
    await expect(notification).toHaveClass(/is-visible/);
    await page.getByRole('button', { name: 'Fermer la notification' }).click();
    await expect(notification).toBeHidden();
  });

  test('anime le contenu lorsqu’on change de page', async ({ page }) => {
    await page.goto('/');
    const transition = await page.evaluate(async () => {
      window.getAllProducts = async () => [];
      await showPage('products');
      const content = document.querySelector('#page-content');
      return {
        heading: document.querySelector('#breadcrumb-current').textContent,
        entering: content.classList.contains('is-entering'),
        animationName: getComputedStyle(content).animationName,
      };
    });

    expect(transition.heading).toBe('Produits & stock');
    expect(transition.entering).toBeTruthy();
    expect(transition.animationName).toBe('bingri-page-enter');
  });

  test('calcule des rapports sur les données confirmées et la période choisie', async ({ page }) => {
    await page.goto('/');
    const report = await page.evaluate(async () => {
      window.getAllSales = async () => [
        { id: 'report-sale-1', date: '2026-12-02T12:00:00.000Z', amount: 10000, productId: 'rice', productName: 'Riz', quantity: 2, payment: 'Espèces', client: 'Client A' },
        { id: 'report-sale-pending', date: '2026-12-03T12:00:00.000Z', amount: 5000, productId: 'oil', productName: 'Huile', quantity: 1, payment: 'Crédit', syncState: 'pending' },
        { id: 'report-sale-old', date: '2026-11-30T12:00:00.000Z', amount: 3000, productId: 'sugar', productName: 'Sucre', quantity: 1, payment: 'Mobile Money' },
      ];
      window.getAllExpenses = async () => [
        { id: 'report-expense-1', date: '2026-12-02T12:00:00.000Z', amount: 1500, category: 'Transport', description: 'Course' },
        { id: 'report-expense-pending', date: '2026-12-03T12:00:00.000Z', amount: 5000, category: 'Loyer', description: 'En attente', syncState: 'pending' },
      ];
      window.getAllProducts = async () => [
        { id: 'rice', name: 'Riz', quantity: 8, lowStockThreshold: 2 },
        { id: 'pending-product', name: 'Brouillon', quantity: 10, lowStockThreshold: 2, syncState: 'pending' },
      ];
      window.getAllCredits = async () => [
        { id: 'report-credit-1', createdAt: '2026-12-02T12:00:00.000Z', initialAmount: 3000, remainingAmount: 1200, status: 'pending', client: 'Client A' },
        { id: 'report-credit-old', createdAt: '2026-11-29T12:00:00.000Z', initialAmount: 4000, remainingAmount: 0, status: 'paid', client: 'Client B' },
      ];
      await showPage('reports');
      const form = document.querySelector('#report-filters');
      form.elements.start.value = '2026-12-01';
      form.elements.end.value = '2026-12-31';
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      return {
        sales: document.querySelector('#report-sales-total').textContent.replace(/\D/g, ''),
        expenses: document.querySelector('#report-expenses-total').textContent.replace(/\D/g, ''),
        credits: document.querySelector('.report-metrics .metric-card:nth-child(3) strong').textContent.replace(/\D/g, ''),
        outstanding: document.querySelector('.report-metrics .metric-card:nth-child(4) strong').textContent.replace(/\D/g, ''),
        stock: document.querySelector('.report-metrics .metric-card:nth-child(5) strong').textContent,
        rows: document.querySelectorAll('.report-operations-panel tbody tr').length,
      };
    });

    expect(report).toEqual({ sales: '10000', expenses: '1500', credits: '3000', outstanding: '1200', stock: '8', rows: 2 });
  });

  test('exporte les opérations confirmées du rapport en CSV', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(async () => {
      document.querySelector('#app-shell').hidden = false;
      window.getAllSales = async () => [
        { id: 'csv-sale', date: '2026-12-02T12:00:00.000Z', amount: 2500, productId: 'rice', productName: 'Riz', quantity: 1, payment: 'Espèces', client: '=HYPERLINK("https://example.test","Ouvrir")' },
        { id: 'csv-sale-whitespace', date: '2026-12-02T12:30:00.000Z', amount: 100, productId: 'rice', productName: 'Riz', quantity: 1, payment: 'Espèces', client: '\u2003=1+1' },
      ];
      window.getAllExpenses = async () => [{ id: 'csv-expense', date: '2026-12-02T12:00:00.000Z', amount: 500, category: 'Transport', description: 'Course' }];
      window.getAllProducts = async () => [];
      window.getAllCredits = async () => [];
      await showPage('reports');
      const form = document.querySelector('#report-filters');
      form.elements.start.value = '2026-12-01';
      form.elements.end.value = '2026-12-31';
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    const downloadPromise = page.waitForEvent('download');
    await page.locator('#export-report').click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('bingri-rapport-2026-12-01-2026-12-31.csv');
    const csv = require('fs').readFileSync(await download.path(), 'utf8');
    expect(csv).toContain('Riz');
    expect(csv).toContain('Course');
    expect(csv).toContain('Confirmée');
    expect(csv).toContain(`"'=HYPERLINK(""https://example.test"",""Ouvrir"")"`);
    expect(csv).toContain(`"'${String.fromCodePoint(0x2003)}=1+1"`);
    expect(csv).not.toContain('"=HYPERLINK');
  });

  test('permet de poser une question à l’assistant et affiche sa réponse sans HTML interprété', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(async () => {
      document.querySelector('#app-shell').hidden = false;
      window.BingriData = {
        askBusinessAssistant: async messages => {
          window.lastAssistantPayload = messages;
          return { answer: 'Les ventes confirmées progressent. <script>non exécuté</script>' };
        },
      };
      await showPage('intelligence');
    });

    const question = 'Comment vont mes ventes ?';
    await page.locator('#assistant-prompt').fill(question);
    await expect(page.locator('#assistant-char-count')).toHaveText(`${question.length} / 1 200`);
    await page.locator('#assistant-form button[type="submit"]').click();
    await expect(page.locator('.assistant-message-user')).toContainText(question);
    const answer = page.locator('.assistant-message-ai').last();
    await expect(answer).toContainText('Les ventes confirmées progressent. <script>non exécuté</script>');
    await expect(page.locator('.assistant-message-ai script')).toHaveCount(0);
    const sentMessages = await page.evaluate(() => window.lastAssistantPayload);
    expect(sentMessages).toEqual([{ role: 'user', content: question }]);
  });

  test('expose un manifeste installable et met en cache le shell de la PWA', async ({ page }) => {
    await page.goto('/');

    const manifestResponse = await page.request.get('/manifest.webmanifest');
    expect(manifestResponse.ok()).toBeTruthy();
    const manifest = await manifestResponse.json();
    expect(manifest.name).toBe('Bingri');
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBe('./');
    expect(manifest.icons.length).toBeGreaterThanOrEqual(2);

    await page.waitForFunction(() => Boolean(navigator.serviceWorker?.controller));
    const workerState = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      const cacheNames = await caches.keys();
      const cache = await caches.open('bingri-v10');
      const cachedPaths = (await cache.keys()).map((request) => new URL(request.url).pathname);
      return {
        active: Boolean(registration.active),
        cacheNames,
        cachedPaths,
      };
    });

    expect(workerState.active).toBeTruthy();
    expect(workerState.cacheNames).toContain('bingri-v10');
    expect(workerState.cachedPaths).toContain('/index.html');
    expect(workerState.cachedPaths).toContain('/css/style.css');
    expect(workerState.cachedPaths).toContain('/js/supabase-config.js');
  });

  test('remplace le cache précédent pour diffuser les corrections aux PWA installées', async ({ page }) => {
    await page.goto('/manifest.webmanifest');
    await page.evaluate(async () => {
      const oldCache = await caches.open('bingri-v8');
      const marker = new URL('./retired-shell.txt', location.href);
      await oldCache.put(marker, new Response('ancienne version'));
    });

    await page.goto('/');
    await page.waitForFunction(() => Boolean(navigator.serviceWorker?.controller));
    const cacheNames = await page.evaluate(() => caches.keys());
    expect(cacheNames).toContain('bingri-v10');
    expect(cacheNames).not.toContain('bingri-v8');
  });

  test('sert la configuration Supabase en cache après le passage hors ligne', async ({ page, context }) => {
    await page.goto('/');
    await page.waitForFunction(() => Boolean(navigator.serviceWorker?.controller));

    try {
      await context.setOffline(true);
      const source = await page.evaluate(async () => {
        const response = await fetch('./js/supabase-config.js');
        return response.ok ? response.text() : '';
      });
      expect(source).toContain('window.BINGRI_SUPABASE_CONFIG');
    } finally {
      await context.setOffline(false);
    }
  });

  test('sert la page de connexion depuis le cache après une première visite hors ligne', async ({ page, context }) => {
    await page.goto('/');
    await page.waitForFunction(() => Boolean(navigator.serviceWorker?.controller));

    try {
      await context.setOffline(true);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(page).toHaveTitle(/Bingri/);
      await expect(page.locator('#auth-gate')).toBeVisible();
    } finally {
      await context.setOffline(false);
    }
  });

  test('préremplit une dépense avec la date locale de Brazzaville', async ({ browser, baseURL }) => {
    const context = await browser.newContext({ timezoneId: 'Africa/Brazzaville' });
    const page = await context.newPage();
    await page.addInitScript(() => {
      const NativeDate = Date;
      const fixedDate = '2026-12-04T23:30:00.000Z';
      class FixedDate extends NativeDate {
        constructor(...args) {
          super(...(args.length ? args : [fixedDate]));
        }
        static now() {
          return new NativeDate(fixedDate).getTime();
        }
      }
      Object.defineProperty(window, 'Date', { value: FixedDate });
    });

    try {
      await page.goto(baseURL);
      const defaultDate = await page.evaluate(() =>
        createExpenseDialog().querySelector('input[name="date"]').value
      );
      expect(defaultDate).toBe('2026-12-05');
    } finally {
      await context.close();
    }
  });

  test('rend les lignes de ventes du tableau de bord sans cellule d’action parasite', async ({ page }) => {
    await page.goto('/');
    const rows = await page.evaluate(async () => {
      window.getAllSales = async () => [
        { id: 'audit-sale-1', client: 'Client A', date: '2026-12-05T10:00:00.000Z', amount: 100, payment: 'Espèces' },
        { id: 'audit-sale-2', client: 'Client B', date: '2026-12-05T11:00:00.000Z', amount: 200, payment: 'Crédit' },
      ];
      window.updateDashboardMetrics = async () => {};
      await restoreSavedSales();
      return Array.from(document.querySelector('#page-content tbody').rows, row => ({
        cells: row.cells.length,
        editButtons: row.querySelectorAll('.edit-sale').length,
      }));
    });

    expect(rows).toEqual([
      { cells: 5, editButtons: 0 },
      { cells: 5, editButtons: 0 },
    ]);
  });

  test('rapporte le vrai nombre d’opérations en attente en mode hors ligne', async ({ page, context }) => {
    await page.goto('/');
    try {
      await context.setOffline(true);
      const result = await page.evaluate(async () => {
        const userId = 'playwright-offline-regression';
        const id = crypto.randomUUID();
        const saved = await BingriData.saveProduct({
          id,
          name: 'Produit de test local',
          reference: `TEST-${id.slice(0, 8)}`,
          purchasePrice: 0,
          sellingPrice: 1,
          quantity: 1,
          lowStockThreshold: 5,
        }, userId);
        const sync = await BingriData.syncOutbox(userId);
        const rows = await BingriData.listOutbox(userId);
        const remaining = rows.filter(row => row.status === 'pending').length;
        await BingriData.removeOutbox(id, userId);
        return { saveStatus: saved.status, reportedPending: sync.pending, actualPending: remaining };
      });

      expect(result).toEqual({ saveStatus: 'pending', reportedPending: 1, actualPending: 1 });
    } finally {
      await context.setOffline(false);
    }
  });

  test('nomme les boutons de fermeture des dialogues pour les technologies d’assistance', async ({ page }) => {
    await page.goto('/');
    const labels = await page.evaluate(async () => {
      window.getAllProducts = async () => [];
      await renderProductsPage();
      const expenseDialog = createExpenseDialog();
      return {
        payment: document.querySelector('#close-payment-dialog')?.getAttribute('aria-label'),
        product: document.querySelector('#close-product-dialog')?.getAttribute('aria-label'),
        expense: expenseDialog.querySelector('#close-expense-dialog')?.getAttribute('aria-label'),
      };
    });

    expect(labels).toEqual({ payment: 'Fermer', product: 'Fermer', expense: 'Fermer' });
  });

  test('verrouille les ventes et réutilise la même clé après une saisie en attente', async ({ page }) => {
    await page.goto('/');
    const result = await page.evaluate(async () => {
      saleProducts = [{ id: 'product-1', name: 'Produit test', sellingPrice: 100, quantity: 10 }];
      saleClients = [];
      const productSelect = document.querySelector('#sale-product');
      productSelect.replaceChildren(new Option('Produit test', 'product-1'));
      window.refreshOutboxNotice = async () => {};
      window.showPage = async () => {};

      const form = document.querySelector('#sale-form');
      const setSaleValues = () => {
        productSelect.value = 'product-1';
        document.querySelector('#sale-client').value = 'Client test';
        document.querySelector('#sale-quantity').value = '1';
        document.querySelector('#sale-payment').value = 'Espèces';
      };
      const calls = [];
      let resolveFirst;
      window.saveSaleWithStock = sale => {
        calls.push({ id: sale.id, date: sale.date });
        if (calls.length === 1) {
          return new Promise(resolve => { resolveFirst = resolve; });
        }
        return Promise.resolve({ status: 'confirmed' });
      };

      const submit = () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      setSaleValues();
      submit();
      submit();
      await new Promise(resolve => setTimeout(resolve, 0));
      const concurrentCalls = calls.length;
      const disabledWhilePending = form.querySelector('button[type="submit"]').disabled;
      resolveFirst({ status: 'pending' });
      await new Promise(resolve => setTimeout(resolve, 0));
      setSaleValues();
      submit();
      await new Promise(resolve => setTimeout(resolve, 0));
      return { concurrentCalls, disabledWhilePending, calls };
    });

    expect(result.concurrentCalls).toBe(1);
    expect(result.disabledWhilePending).toBeTruthy();
    expect(result.calls).toHaveLength(2);
    expect(result.calls[1]).toEqual(result.calls[0]);
  });

  test('verrouille les versements et conserve la clé après une saisie en attente', async ({ page }) => {
    await page.goto('/');
    const result = await page.evaluate(async () => {
      window.refreshOutboxNotice = async () => {};
      window.renderCreditsPage = async () => {};
      const calls = [];
      let resolveFirst;
      window.addCreditPayment = (creditId, amount, intent) => {
        calls.push({ creditId, amount, id: intent.id, occurredAt: intent.occurredAt });
        if (calls.length === 1) {
          return new Promise(resolve => { resolveFirst = resolve; });
        }
        return Promise.resolve({ status: 'confirmed' });
      };

      const form = document.querySelector('#payment-form');
      const setPaymentValues = () => {
        document.querySelector('#payment-credit-id').value = 'credit-1';
        document.querySelector('#payment-amount').value = '500';
      };
      const submit = () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      setPaymentValues();
      submit();
      submit();
      await new Promise(resolve => setTimeout(resolve, 0));
      const concurrentCalls = calls.length;
      const disabledWhilePending = form.querySelector('button[type="submit"]').disabled;
      resolveFirst({ status: 'pending' });
      await new Promise(resolve => setTimeout(resolve, 0));
      setPaymentValues();
      submit();
      await new Promise(resolve => setTimeout(resolve, 0));
      return { concurrentCalls, disabledWhilePending, calls };
    });

    expect(result.concurrentCalls).toBe(1);
    expect(result.disabledWhilePending).toBeTruthy();
    expect(result.calls).toHaveLength(2);
    expect(result.calls[1]).toEqual(result.calls[0]);
  });

  test('verrouille les dépenses et conserve l’identifiant après une saisie en attente, même avec un nouveau dialogue', async ({ page }) => {
    await page.goto('/');
    const result = await page.evaluate(async () => {
      window.refreshOutboxNotice = async () => {};
      window.renderExpensesPage = async () => {};
      const dialog = createExpenseDialog();
      const calls = [];
      let resolveFirst;
      window.saveExpense = expense => {
        calls.push(expense.id);
        if (calls.length === 1) {
          return new Promise(resolve => { resolveFirst = resolve; });
        }
        return Promise.resolve({ status: 'confirmed' });
      };

      const setExpenseValues = form => {
        form.elements.description.value = 'Fournitures test';
        form.elements.category.value = 'Fournitures';
        form.elements.amount.value = '500';
        form.elements.date.value = localDateInputValue();
      };
      let form = dialog.querySelector('#expense-form');
      const submit = target => target.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      setExpenseValues(form);
      submit(form);
      submit(form);
      await new Promise(resolve => setTimeout(resolve, 0));
      const concurrentCalls = calls.length;
      const disabledWhilePending = form.querySelector('button[type="submit"]').disabled;
      resolveFirst({ status: 'pending' });
      await new Promise(resolve => setTimeout(resolve, 0));

      form = createExpenseDialog().querySelector('#expense-form');
      setExpenseValues(form);
      submit(form);
      await new Promise(resolve => setTimeout(resolve, 0));
      return { concurrentCalls, disabledWhilePending, ids: calls };
    });

    expect(result.concurrentCalls).toBe(1);
    expect(result.disabledWhilePending).toBeTruthy();
    expect(result.ids).toHaveLength(2);
    expect(result.ids[1]).toBe(result.ids[0]);
  });

  test('transmet les identifiants et horodatages stables aux écritures financières', async ({ page }) => {
    await page.goto('/');
    const result = await page.evaluate(async () => {
      const client = window.BingriSupabase.client;
      const originalRpc = client.rpc;
      const originalInsert = client.insert;
      const calls = { rpc: [], insert: [] };
      client.rpc = async (name, args) => {
        calls.rpc.push({ name, args });
        return { accepted: true };
      };
      client.insert = async (table, row) => {
        calls.insert.push({ table, row });
        return [row];
      };

      try {
        const saleId = '11111111-1111-4111-8111-111111111111';
        const paymentId = '22222222-2222-4222-8222-222222222222';
        const expenseId = '33333333-3333-4333-8333-333333333333';
        const occurredAt = '2026-12-05T10:15:00.000Z';
        const saleResult = await BingriData.createSale({
          id: saleId,
          clientId: null,
          client: 'Client test',
          productId: 'product-1',
          quantity: 1,
          unitPrice: 100,
          payment: 'Espèces',
          date: occurredAt,
        }, 'user-1');
        const paymentResult = await BingriData.addCreditPayment('credit-1', 50, 'user-1', {
          id: paymentId,
          occurredAt,
        });
        const expenseResult = await BingriData.saveExpense({
          id: expenseId,
          description: 'Fournitures test',
          category: 'Fournitures',
          amount: 50,
          date: '2026-12-05T12:00:00.000Z',
        }, 'user-1');
        return { calls, statuses: [saleResult.status, paymentResult.status, expenseResult.status] };
      } finally {
        client.rpc = originalRpc;
        client.insert = originalInsert;
      }
    });

    expect(result.statuses).toEqual(['confirmed', 'confirmed', 'confirmed']);
    expect(result.calls.rpc).toEqual([
      expect.objectContaining({
        name: 'create_sale',
        args: expect.objectContaining({
          p_sale_id: '11111111-1111-4111-8111-111111111111',
          p_occurred_at: '2026-12-05T10:15:00.000Z',
        }),
      }),
      expect.objectContaining({
        name: 'record_credit_payment',
        args: expect.objectContaining({
          p_payment_id: '22222222-2222-4222-8222-222222222222',
          p_occurred_at: '2026-12-05T10:15:00.000Z',
        }),
      }),
    ]);
    expect(result.calls.insert).toEqual([
      expect.objectContaining({
        table: 'expenses',
        row: expect.objectContaining({ id: '33333333-3333-4333-8333-333333333333' }),
      }),
    ]);
  });

  test('libère une intention lorsque la file confirme son opération', async ({ page, context }) => {
    await page.goto('/');
    let queued;
    try {
      await context.setOffline(true);
      queued = await page.evaluate(async () => {
        const values = { creditId: 'credit-1', amount: 50 };
        const intent = await getFormSubmissionIntent('credit-payment', values);
        const result = await BingriData.addCreditPayment(values.creditId, values.amount, 'playwright-stable-intent', intent);
        return { id: intent.id, status: result.status };
      });
    } finally {
      await context.setOffline(false);
    }

    const result = await page.evaluate(async intentId => {
      const values = { creditId: 'credit-1', amount: 50 };
      const client = window.BingriSupabase.client;
      const originalRpc = client.rpc;
      client.rpc = async () => ({ accepted: true });
      try {
        const retry = await getFormSubmissionIntent('credit-payment', values);
        const sync = await BingriData.syncOutbox('playwright-stable-intent');
        clearSettledSubmissionIntents(sync.settledIds);
        const nextOperation = await getFormSubmissionIntent('credit-payment', values);
        return { retryId: retry.id, nextId: nextOperation.id, settledIds: sync.settledIds };
      } finally {
        client.rpc = originalRpc;
        await BingriData.removeOutbox(intentId, 'playwright-stable-intent');
      }
    }, queued.id);

    expect(queued.status).toBe('pending');
    expect(result.retryId).toBe(queued.id);
    expect(result.settledIds).toContain(queued.id);
    expect(result.nextId).not.toBe(queued.id);
  });

  test('retrouve la clé d’un versement en attente après rechargement', async ({ page, context }) => {
    await page.goto('/');
    let queued;
    try {
      await context.setOffline(true);
      queued = await page.evaluate(async () => {
        const userId = 'playwright-persisted-intent';
        const values = { creditId: 'credit-2', amount: 125 };
        activeUser = { id: userId };
        const intent = await getFormSubmissionIntent('credit-payment', values);
        const result = await BingriData.addCreditPayment(values.creditId, values.amount, userId, intent);
        return { id: intent.id, occurredAt: intent.occurredAt, status: result.status };
      });
    } finally {
      await context.setOffline(false);
    }

    await page.reload();
    const recovered = await page.evaluate(async () => {
      const userId = 'playwright-persisted-intent';
      const values = { creditId: 'credit-2', amount: 125 };
      activeUser = { id: userId };
      const intent = await getFormSubmissionIntent('credit-payment', values);
      await BingriData.removeOutbox(intent.id, userId);
      return { id: intent.id, occurredAt: intent.occurredAt };
    });

    expect(queued.status).toBe('pending');
    expect(recovered.id).toBe(queued.id);
    expect(recovered.occurredAt).toBe(queued.occurredAt);
  });

  test('retrouve les identifiants en attente des ventes et dépenses dans la file locale', async ({ page, context }) => {
    await page.goto('/');
    let result;
    try {
      await context.setOffline(true);
      result = await page.evaluate(async () => {
        const userId = 'playwright-financial-retry';
        activeUser = { id: userId };
        const saleValues = {
          client: 'Client test',
          clientId: null,
          productId: 'product-3',
          unitPrice: 75,
          quantity: 2,
          payment: 'Mobile Money',
        };
        const saleIntent = await getFormSubmissionIntent('sale-create', saleValues);
        const saleResult = await BingriData.createSale({
          id: saleIntent.id,
          ...saleValues,
          date: saleIntent.occurredAt,
        }, userId);

        const expenseValues = {
          description: 'Transport test',
          category: 'Transport',
          amount: 300,
          date: '2026-12-05T12:00:00.000Z',
        };
        const expenseIntent = await getFormSubmissionIntent('expense-create', expenseValues);
        const expenseResult = await BingriData.saveExpense({ id: expenseIntent.id, ...expenseValues }, userId);

        const saleRetry = await BingriData.findPendingSubmission('sale-create', saleValues, userId);
        const expenseRetry = await BingriData.findPendingSubmission('expense-create', expenseValues, userId);
        await BingriData.removeOutbox(saleIntent.id, userId);
        await BingriData.removeOutbox(expenseIntent.id, userId);
        return {
          statuses: [saleResult.status, expenseResult.status],
          sale: { originalId: saleIntent.id, retryId: saleRetry?.id, occurredAt: saleRetry?.occurredAt },
          expense: { originalId: expenseIntent.id, retryId: expenseRetry?.id },
        };
      });
    } finally {
      await context.setOffline(false);
    }

    expect(result.statuses).toEqual(['pending', 'pending']);
    expect(result.sale.retryId).toBe(result.sale.originalId);
    expect(result.sale.occurredAt).toBeTruthy();
    expect(result.expense.retryId).toBe(result.expense.originalId);
  });
});
