(function () {
  "use strict";

  const api = window.BingriSupabase?.client;
  const DB_NAME = "BingriSharedDataCache";
  const DB_VERSION = 1;
  const CACHE_STORES = ["products", "clients", "sales", "credits", "expenses", "company_settings"];
  const QUEUE_STORE = "outbox";
  const PAYMENT_LABELS = { cash: "Espèces", mobile_money: "Mobile Money", credit: "Crédit" };
  const PAYMENT_VALUES = { "Espèces": "cash", "Mobile Money": "mobile_money", "Crédit": "credit" };

  function currentUserId() {
    return window.BingriRuntime?.userId || null;
  }

  function dbOpen() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error("Le stockage local n’est pas disponible sur cet appareil."));
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        for (const name of CACHE_STORES) {
          if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(QUEUE_STORE)) db.createObjectStore(QUEUE_STORE, { keyPath: "id" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("Ouverture du stockage local impossible."));
      request.onblocked = () => reject(new Error("Stockage local occupé par un autre onglet."));
    });
  }

  async function cacheReplace(storeName, values) {
    let db;
    try { db = await dbOpen(); } catch { return; }
    return new Promise(resolve => {
      let tx;
      try {
        tx = db.transaction(storeName, "readwrite");
        const store = tx.objectStore(storeName);
        store.clear();
        for (const value of values) store.put(value);
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = tx.onabort = () => { db.close(); resolve(); };
      } catch { db.close(); resolve(); }
    });
  }

  async function cacheRead(storeName) {
    let db;
    try { db = await dbOpen(); } catch { return []; }
    return new Promise(resolve => {
      try {
        const tx = db.transaction(storeName, "readonly");
        const request = tx.objectStore(storeName).getAll();
        request.onsuccess = () => { const rows = request.result || []; db.close(); resolve(rows); };
        request.onerror = () => { db.close(); resolve([]); };
      } catch { db.close(); resolve([]); }
    });
  }

  async function cachePut(storeName, value) {
    let db;
    try { db = await dbOpen(); } catch { return; }
    return new Promise(resolve => {
      try {
        const tx = db.transaction(storeName, "readwrite");
        tx.objectStore(storeName).put(value);
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = tx.onabort = () => { db.close(); resolve(); };
      } catch { db.close(); resolve(); }
    });
  }

  async function cacheDelete(storeName, id) {
    let db;
    try { db = await dbOpen(); } catch { return; }
    return new Promise(resolve => {
      try {
        const tx = db.transaction(storeName, "readwrite");
        tx.objectStore(storeName).delete(id);
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = tx.onabort = () => { db.close(); resolve(); };
      } catch { db.close(); resolve(); }
    });
  }

  function isNetworkError(error) {
    return error?.code === "network_error" || error?.status === 0;
  }

  function mapProduct(row) {
    return {
      id: row.id,
      name: row.name,
      reference: row.reference,
      purchasePrice: Number(row.purchase_price ?? row.purchasePrice),
      sellingPrice: Number(row.selling_price ?? row.sellingPrice),
      quantity: Number(row.quantity),
      lowStockThreshold: Number(row.low_stock_threshold ?? row.lowStockThreshold ?? 5),
      createdAt: row.created_at || row.createdAt,
      updatedAt: row.updated_at || row.updatedAt,
      syncState: row.syncState,
    };
  }

  function mapClient(row) {
    return {
      id: row.id,
      name: row.name,
      phone: row.phone || "",
      email: row.email || "",
      notes: row.notes || "",
      createdAt: row.created_at || row.createdAt,
      updatedAt: row.updated_at || row.updatedAt,
      syncState: row.syncState,
    };
  }

  function mapSale(row) {
    return {
      id: row.id,
      clientId: row.client_id,
      client: row.client_name || "—",
      productId: row.product_id,
      productName: row.product_name,
      quantity: Number(row.quantity),
      unitPrice: Number(row.unit_price),
      amount: Number(row.amount),
      payment: PAYMENT_LABELS[row.payment_method] || row.payment_method,
      date: row.occurred_at,
      recordedAt: row.recorded_at,
      updatedAt: row.updated_at || row.updatedAt,
      syncState: row.syncState,
    };
  }

  function mapCredit(row, payments = []) {
    return {
      id: row.id,
      saleId: row.sale_id,
      clientId: row.client_id,
      client: row.client_name || "—",
      initialAmount: Number(row.initial_amount),
      paidAmount: Number(row.paid_amount),
      remainingAmount: Number(row.remaining_amount),
      status: row.status,
      createdAt: row.created_at,
      payments: payments.map(payment => ({ id: payment.id, amount: Number(payment.amount), date: payment.occurred_at })),
    };
  }

  function mapExpense(row) {
    return {
      id: row.id,
      description: row.description,
      category: row.category,
      amount: Number(row.amount),
      date: row.expense_date ? `${row.expense_date}T12:00:00.000Z` : row.date,
      createdAt: row.created_at || row.createdAt,
      updatedAt: row.updated_at || row.updatedAt,
      syncState: row.syncState,
    };
  }

  function dbProduct(product) {
    return {
      id: product.id,
      name: String(product.name || "").trim(),
      reference: String(product.reference || "").trim(),
      purchase_price: Number(product.purchasePrice),
      selling_price: Number(product.sellingPrice),
      quantity: Number(product.quantity),
      low_stock_threshold: Number(product.lowStockThreshold ?? 5),
    };
  }

  function dbClient(client) {
    return {
      id: client.id,
      name: String(client.name || "").trim(),
      phone: String(client.phone || "").trim() || null,
      email: String(client.email || "").trim().toLowerCase() || null,
      notes: String(client.notes || "").trim() || null,
    };
  }

  function dbExpense(expense) {
    return {
      id: expense.id,
      description: String(expense.description || "").trim(),
      category: String(expense.category || "").trim(),
      amount: Number(expense.amount),
      expense_date: String(expense.date || "").slice(0, 10),
    };
  }

  async function addToOutbox(type, id, payload, userId) {
    if (!userId) throw new Error("Compte non identifié. L’opération n’a pas été mise en attente.");
    const db = await dbOpen();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(QUEUE_STORE, "readwrite");
      tx.objectStore(QUEUE_STORE).put({
        id, type, payload, userId,
        createdAt: new Date().toISOString(),
        status: "pending",
        lastError: "",
      });
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error || new Error("File d’attente indisponible.")); };
    });
  }

  async function listOutbox(userId = null) {
    const db = await dbOpen();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(QUEUE_STORE, "readonly");
      const req = tx.objectStore(QUEUE_STORE).getAll();
      req.onsuccess = () => {
        const rows = req.result || [];
        db.close();
        resolve(userId ? rows.filter(row => row.userId === userId) : rows);
      };
      req.onerror = () => { db.close(); reject(req.error); };
    });
  }

  function pendingSubmissionMatches(row, operation, values) {
    const payload = row.payload || {};
    if (operation === "sale-create" && row.type === "sale") {
      return String(payload.p_client_id ?? "") === String(values.clientId ?? "") &&
        String(payload.p_client_name ?? "") === String(values.client || "").trim() &&
        String(payload.p_product_id ?? "") === String(values.productId ?? "") &&
        Number(payload.p_quantity) === Number(values.quantity) &&
        Number(payload.p_unit_price) === Number(values.unitPrice) &&
        (payload.p_payment_method || "cash") === (PAYMENT_VALUES[values.payment] || "cash");
    }
    if (operation === "credit-payment" && row.type === "credit_payment") {
      return String(payload.p_credit_id ?? "") === String(values.creditId ?? "") &&
        Number(payload.p_amount) === Number(values.amount);
    }
    if (operation === "expense-create" && row.type === "expense_create") {
      return String(payload.description ?? "") === String(values.description ?? "") &&
        String(payload.category ?? "") === String(values.category ?? "") &&
        Number(payload.amount) === Number(values.amount) &&
        String(payload.expense_date ?? "") === String(values.date ?? "").slice(0, 10);
    }
    return false;
  }

  async function findPendingSubmission(operation, values, userId) {
    if (!userId) return null;
    const rows = await listOutbox(userId);
    const match = rows
      .filter(row => row.status === "pending" && pendingSubmissionMatches(row, operation, values))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
    if (!match) return null;
    return {
      id: match.id,
      occurredAt: match.payload?.p_occurred_at || match.createdAt,
    };
  }

  async function removeOutbox(id, userId = null) {
    const db = await dbOpen();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(QUEUE_STORE, "readwrite");
      const store = tx.objectStore(QUEUE_STORE);
      if (!userId) {
        store.delete(id);
      } else {
        const request = store.get(id);
        request.onsuccess = () => {
          if (request.result?.userId === userId) store.delete(id);
        };
      }
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
    });
  }

  async function rejectOutbox(operation, message) {
    const db = await dbOpen();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(QUEUE_STORE, "readwrite");
      const store = tx.objectStore(QUEUE_STORE);
      const request = store.get(operation.id);
      request.onsuccess = () => {
        if (request.result) store.put({ ...request.result, status: "rejected", lastError: message, rejectedAt: new Date().toISOString() });
      };
      tx.oncomplete = resolve;
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
    db.close();
    const { type, payload } = operation;
    const storeName = type.startsWith("sale_") ? "sales" : type.startsWith("product_") ? "products" : type.startsWith("client_") ? "clients" : type.startsWith("expense_") ? "expenses" : null;
    if (!storeName) return;
    if (type.endsWith("_create")) {
      await cacheDelete(storeName, payload.id);
    } else if (type.endsWith("_update") && payload.before) {
      await cachePut(storeName, payload.before);
    }
  }

  function mergeOne(map, id, value) {
    if (!id) return;
    map.set(id, value);
  }

  async function mergePending(storeName, values) {
    const userId = currentUserId();
    if (!userId) return values;
    let queue = [];
    try { queue = await listOutbox(userId); } catch { return values; }
    const map = new Map(values.map(value => [value.id, value]));
    for (const operation of queue) {
      if (operation.status !== "pending") continue;
      const { type, payload } = operation;
      if (storeName === "sales" && type === "sale_update") {
        const args = payload.args;
        const before = map.get(args.p_sale_id) || payload.before || {};
        mergeOne(map, args.p_sale_id, {
          ...before,
          clientId: args.p_client_id || null,
          client: args.p_client_name || (args.p_client_id ? before.client : "—"),
          quantity: Number(args.p_quantity),
          amount: Number(before.unitPrice || 0) * Number(args.p_quantity),
          updatedAt: args.p_expected_updated_at,
          pendingBefore: payload.before || before,
          syncState: "pending",
        });
      } else if (storeName === "products" && type === "product_create") {
        mergeOne(map, payload.id, { ...mapProduct(payload), syncState: "pending" });
      } else if (storeName === "products" && type === "product_update") {
        const before = map.get(payload.values.id) || payload.before || {};
        mergeOne(map, payload.values.id, { ...before, ...mapProduct(payload.values), updatedAt: payload.baseUpdatedAt, pendingBefore: payload.before || before, syncState: "pending" });
      } else if (storeName === "clients" && type === "client_create") {
        mergeOne(map, payload.id, { ...mapClient(payload), syncState: "pending" });
      } else if (storeName === "clients" && type === "client_update") {
        const before = map.get(payload.values.id) || payload.before || {};
        mergeOne(map, payload.values.id, { ...before, ...mapClient(payload.values), updatedAt: payload.baseUpdatedAt, pendingBefore: payload.before || before, syncState: "pending" });
      } else if (storeName === "expenses" && type === "expense_create") {
        mergeOne(map, payload.id, { ...mapExpense(payload), syncState: "pending" });
      } else if (storeName === "expenses" && type === "expense_update") {
        const before = map.get(payload.values.id) || payload.before || {};
        mergeOne(map, payload.values.id, { ...before, ...mapExpense(payload.values), updatedAt: payload.baseUpdatedAt, pendingBefore: payload.before || before, syncState: "pending" });
      }
    }
    return Array.from(map.values());
  }

  async function getAllProducts() {
    try {
      const rows = await api.select("products", { select: "id,name,reference,purchase_price,selling_price,quantity,low_stock_threshold,created_at,updated_at", order: "name.asc", limit: "1000" });
      const data = await mergePending("products", rows.map(mapProduct));
      await cacheReplace("products", data);
      return data;
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      return mergePending("products", await cacheRead("products"));
    }
  }

  async function getAllClients() {
    try {
      const rows = await api.select("clients", { select: "id,name,phone,email,notes,created_at,updated_at", order: "name.asc", limit: "1000" });
      const data = await mergePending("clients", rows.map(mapClient));
      await cacheReplace("clients", data);
      return data;
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      return mergePending("clients", await cacheRead("clients"));
    }
  }

  async function getAllSales() {
    try {
      const rows = await api.select("sales", { select: "id,client_id,client_name,product_id,product_name,quantity,unit_price,amount,payment_method,occurred_at,recorded_at,updated_at", order: "occurred_at.desc", limit: "1000" });
      const data = await mergePending("sales", rows.map(mapSale));
      await cacheReplace("sales", data);
      return data;
    } catch (error) {
      if (isNetworkError(error)) return mergePending("sales", await cacheRead("sales"));
      throw error;
    }
  }

  async function getAllCredits() {
    try {
      const [creditRows, paymentRows] = await Promise.all([
        api.select("credits", { select: "id,sale_id,client_id,client_name,initial_amount,paid_amount,remaining_amount,status,created_at,updated_at", order: "created_at.desc", limit: "1000" }),
        api.select("credit_payments", { select: "id,credit_id,amount,occurred_at,recorded_at", order: "occurred_at.desc", limit: "3000" }),
      ]);
      const grouped = new Map();
      for (const payment of paymentRows) {
        if (!grouped.has(payment.credit_id)) grouped.set(payment.credit_id, []);
        grouped.get(payment.credit_id).push(payment);
      }
      const data = creditRows.map(row => mapCredit(row, grouped.get(row.id) || []));
      await cacheReplace("credits", data);
      return data;
    } catch (error) {
      if (isNetworkError(error)) return cacheRead("credits");
      throw error;
    }
  }

  async function getAllExpenses() {
    try {
      const rows = await api.select("expenses", { select: "id,description,category,amount,expense_date,created_at,updated_at", order: "expense_date.desc,created_at.desc", limit: "1000" });
      const data = await mergePending("expenses", rows.map(mapExpense));
      await cacheReplace("expenses", data);
      return data;
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      return mergePending("expenses", await cacheRead("expenses"));
    }
  }

  async function getCompanySettings() {
    try {
      const rows = await api.select("company_settings", { select: "id,company_name,currency_label", id: "eq.1", limit: "1" });
      const data = rows?.[0] || { id: 1, company_name: "Mon entreprise", currency_label: "FCFA" };
      await cacheReplace("company_settings", [data]);
      return data;
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      return (await cacheRead("company_settings"))[0] || { id: 1, company_name: "Mon entreprise", currency_label: "FCFA" };
    }
  }

  async function queueOrThrow(type, id, payload, userId, error) {
    if (!isNetworkError(error)) throw error;
    await addToOutbox(type, id, payload, userId);
    return { status: "pending" };
  }

  async function saveProduct(product, userId) {
    const payload = dbProduct(product);
    if (!navigator.onLine) {
      await addToOutbox("product_create", product.id, payload, userId);
      await cachePut("products", { ...mapProduct(payload), syncState: "pending" });
      return { status: "pending" };
    }
    try {
      const rows = await api.insert("products", payload);
      return { status: "confirmed", product: rows?.[0] ? mapProduct(rows[0]) : product };
    } catch (error) {
      const result = await queueOrThrow("product_create", product.id, payload, userId, error);
      if (result.status === "pending") await cachePut("products", { ...mapProduct(payload), syncState: "pending" });
      return result;
    }
  }

  async function updateProduct(product, userId) {
    if (!product.updatedAt) throw new Error("Cette fiche n’a pas de version serveur vérifiable. Reconnecte-toi avant de la modifier.");
    const payload = { values: dbProduct(product), baseUpdatedAt: product.updatedAt, before: product };
    if (!navigator.onLine) {
      await addToOutbox("product_update", crypto.randomUUID(), payload, userId);
      await cachePut("products", { ...product, pendingBefore: product, syncState: "pending" });
      return { status: "pending" };
    }
    try {
      const rows = await api.update("products", { id: `eq.${product.id}`, updated_at: `eq.${product.updatedAt}` }, dbProduct(product));
      if (!rows?.length) throw new Error("Conflit : le produit a été modifié ailleurs. Recharge la page avant de réessayer.");
      return { status: "confirmed", product: mapProduct(rows[0]) };
    } catch (error) {
      if (error instanceof Error && !error.status && !isNetworkError(error)) throw error;
      const result = await queueOrThrow("product_update", crypto.randomUUID(), payload, userId, error);
      if (result.status === "pending") await cachePut("products", { ...product, pendingBefore: product, syncState: "pending" });
      return result;
    }
  }

  async function saveClient(client, userId) {
    const payload = dbClient(client);
    if (!navigator.onLine) {
      await addToOutbox("client_create", client.id, payload, userId);
      await cachePut("clients", { ...mapClient(payload), syncState: "pending" });
      return { status: "pending" };
    }
    try {
      const rows = await api.insert("clients", payload);
      return { status: "confirmed", client: rows?.[0] ? mapClient(rows[0]) : client };
    } catch (error) {
      const result = await queueOrThrow("client_create", client.id, payload, userId, error);
      if (result.status === "pending") await cachePut("clients", { ...mapClient(payload), syncState: "pending" });
      return result;
    }
  }

  async function updateClient(client, userId) {
    if (!client.updatedAt) throw new Error("Cette fiche n’a pas de version serveur vérifiable. Reconnecte-toi avant de la modifier.");
    const payload = { values: dbClient(client), baseUpdatedAt: client.updatedAt, before: client };
    if (!navigator.onLine) {
      await addToOutbox("client_update", crypto.randomUUID(), payload, userId);
      await cachePut("clients", { ...client, pendingBefore: client, syncState: "pending" });
      return { status: "pending" };
    }
    try {
      const rows = await api.update("clients", { id: `eq.${client.id}`, updated_at: `eq.${client.updatedAt}` }, dbClient(client));
      if (!rows?.length) throw new Error("Conflit : le client a été modifié ailleurs. Recharge la page avant de réessayer.");
      return { status: "confirmed", client: mapClient(rows[0]) };
    } catch (error) {
      if (error instanceof Error && !error.status && !isNetworkError(error)) throw error;
      const result = await queueOrThrow("client_update", crypto.randomUUID(), payload, userId, error);
      if (result.status === "pending") await cachePut("clients", { ...client, pendingBefore: client, syncState: "pending" });
      return result;
    }
  }

  async function getAllTeamMembers() {
    return api.select("profiles", { select: "id,email,full_name,role,is_active,created_at,invited_at", order: "full_name.asc", limit: "500" });
  }

  function salePayload(sale) {
    return {
      p_sale_id: sale.id,
      p_client_id: sale.clientId || null,
      p_client_name: String(sale.client || "").trim() || null,
      p_product_id: sale.productId,
      p_quantity: Number(sale.quantity),
      p_unit_price: Number(sale.unitPrice),
      p_payment_method: PAYMENT_VALUES[sale.payment] || "cash",
      p_occurred_at: sale.date || new Date().toISOString(),
    };
  }

  async function createSale(sale, userId) {
    const payload = salePayload(sale);
    try {
      if (!navigator.onLine) throw { code: "network_error" };
      return { status: "confirmed", result: await api.rpc("create_sale", payload) };
    } catch (error) {
      return queueOrThrow("sale", sale.id, payload, userId, error);
    }
  }

  async function updateSale(sale, userId) {
    if (!sale.updatedAt) throw new Error("Cette vente n’a pas de version serveur vérifiable. Recharge la page avant de la modifier.");
    const args = {
      p_sale_id: sale.id,
      p_client_id: sale.clientId || null,
      p_client_name: String(sale.client || "").trim() || null,
      p_quantity: Number(sale.quantity),
      p_expected_updated_at: sale.updatedAt,
    };
    const before = sale.pendingBefore || sale;
    const payload = { args, before };
    if (!navigator.onLine) {
      await addToOutbox("sale_update", crypto.randomUUID(), payload, userId);
      await cachePut("sales", { ...sale, amount: Number(sale.unitPrice) * Number(sale.quantity), pendingBefore: before, syncState: "pending" });
      return { status: "pending" };
    }
    try {
      return { status: "confirmed", result: await api.rpc("update_sale", args) };
    } catch (error) {
      const result = await queueOrThrow("sale_update", crypto.randomUUID(), payload, userId, error);
      if (result.status === "pending") {
        await cachePut("sales", { ...sale, amount: Number(sale.unitPrice) * Number(sale.quantity), pendingBefore: before, syncState: "pending" });
      }
      return result;
    }
  }

  async function addCreditPayment(creditId, amount, userId, intent = null) {
    const paymentId = intent?.id || crypto.randomUUID();
    const payload = {
      p_payment_id: paymentId,
      p_credit_id: creditId,
      p_amount: Number(amount),
      p_occurred_at: intent?.occurredAt || new Date().toISOString(),
    };
    try {
      if (!navigator.onLine) throw { code: "network_error" };
      return { status: "confirmed", result: await api.rpc("record_credit_payment", payload) };
    } catch (error) {
      const result = await queueOrThrow("credit_payment", paymentId, payload, userId, error);
      return result.status === "pending" ? { ...result, id: paymentId } : result;
    }
  }

  async function saveExpense(expense, userId) {
    const payload = dbExpense(expense);
    try {
      if (!navigator.onLine) throw { code: "network_error" };
      const rows = await api.insert("expenses", payload);
      return { status: "confirmed", expense: rows?.[0] ? mapExpense(rows[0]) : expense };
    } catch (error) {
      const result = await queueOrThrow("expense_create", expense.id, payload, userId, error);
      if (result.status === "pending") await cachePut("expenses", { ...mapExpense(payload), syncState: "pending" });
      return result;
    }
  }

  async function updateExpense(expense, userId) {
    if (!expense.updatedAt) throw new Error("Cette dépense n’a pas de version serveur vérifiable. Reconnecte-toi avant de la modifier.");
    const payload = { values: dbExpense(expense), baseUpdatedAt: expense.updatedAt, before: expense };
    if (!navigator.onLine) {
      await addToOutbox("expense_update", crypto.randomUUID(), payload, userId);
      await cachePut("expenses", { ...expense, pendingBefore: expense, syncState: "pending" });
      return { status: "pending" };
    }
    try {
      const rows = await api.update("expenses", { id: `eq.${expense.id}`, updated_at: `eq.${expense.updatedAt}` }, dbExpense(expense));
      if (!rows?.length) throw new Error("Conflit : la dépense a été modifiée ailleurs. Recharge la page avant de réessayer.");
      return { status: "confirmed", expense: mapExpense(rows[0]) };
    } catch (error) {
      if (error instanceof Error && !error.status && !isNetworkError(error)) throw error;
      const result = await queueOrThrow("expense_update", crypto.randomUUID(), payload, userId, error);
      if (result.status === "pending") await cachePut("expenses", { ...expense, pendingBefore: expense, syncState: "pending" });
      return result;
    }
  }

  function fieldsMatch(serverRow, values) {
    return Object.entries(values).every(([key, expected]) =>
      String(serverRow?.[key] ?? "") === String(expected ?? "")
    );
  }

  async function syncOne(operation) {
    const { type, payload } = operation;
    if (type === "sale") return api.rpc("create_sale", payload);
    if (type === "sale_update") return api.rpc("update_sale", payload.args);
    if (type === "credit_payment") return api.rpc("record_credit_payment", payload);
    if (type === "product_create") return api.insert("products", payload, { upsert: true });
    if (type === "client_create") return api.insert("clients", payload, { upsert: true });
    if (type === "expense_create") return api.insert("expenses", payload, { upsert: true });
    if (["product_update", "client_update", "expense_update"].includes(type)) {
      const table = type.split("_")[0] === "product" ? "products" : type.split("_")[0] === "client" ? "clients" : "expenses";
      const values = { ...payload.values };
      const rows = await api.update(table, {
        id: `eq.${values.id}`,
        updated_at: `eq.${payload.baseUpdatedAt}`,
      }, values);
      if (rows?.length) return rows;
      const current = await api.select(table, {
        select: Object.keys(values).join(","),
        id: `eq.${values.id}`,
        limit: "1",
      });
      if (current?.[0] && fieldsMatch(current[0], values)) return current;
      throw new Error("Conflit de synchronisation : la fiche a changé sur le serveur. Vérifie la version actuelle avant de la ressaisir.");
    }
    throw new Error("Type d’opération hors ligne inconnu.");
  }

  async function syncOutbox(userId) {
    if (!navigator.onLine) {
      const remaining = await listOutbox(userId);
      return {
        confirmed: 0,
        rejected: 0,
        pending: remaining.filter(row => row.status === "pending").length,
        settledIds: [],
      };
    }
    const rows = (await listOutbox(userId)).filter(row => row.status === "pending").sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    let confirmed = 0;
    let rejected = 0;
    const settledIds = [];
    for (const operation of rows) {
      try {
        await syncOne(operation);
        await removeOutbox(operation.id);
        confirmed += 1;
        settledIds.push(operation.id);
      } catch (error) {
        if (isNetworkError(error) || [401, 403, 408, 429].includes(error.status) || Number(error.status) >= 500) break;
        await rejectOutbox(operation, error.message || "Opération refusée par le serveur.");
        rejected += 1;
        settledIds.push(operation.id);
      }
    }
    const remaining = await listOutbox(userId);
    return {
      confirmed,
      rejected,
      pending: remaining.filter(row => row.status === "pending").length,
      settledIds,
    };
  }

  async function outboxCount(userId) {
    return (await listOutbox(userId)).length;
  }

  async function saveCompanySettings(companyName, currencyLabel) {
    return api.rpc("update_company_settings", { p_company_name: companyName, p_currency_label: currencyLabel });
  }

  async function inviteMember(email, fullName, role) {
    return api.request("/functions/v1/invite-member", { method: "POST", body: { email, full_name: fullName, role } });
  }

  async function updateMember(userId, role, isActive) {
    return api.request("/functions/v1/manage-member", { method: "POST", body: { user_id: userId, role, is_active: isActive } });
  }

  async function acceptInvitation() {
    return api.request("/functions/v1/accept-invitation", { method: "POST", body: {} });
  }

  async function askBusinessAssistant(messages) {
    return api.request("/functions/v1/business-assistant", { method: "POST", body: { messages } });
  }

  window.BingriData = Object.freeze({
    getAllProducts, getAllClients, getAllSales, getAllCredits, getAllExpenses, getCompanySettings,
    saveProduct, updateProduct, saveClient, updateClient, getAllTeamMembers,
    createSale, updateSale, addCreditPayment, saveExpense, updateExpense,
    listOutbox, findPendingSubmission, removeOutbox, syncOutbox, outboxCount, saveCompanySettings,
    inviteMember, updateMember, acceptInvitation, askBusinessAssistant,
  });
})();
