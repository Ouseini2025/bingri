
/* ==========================================
   BINGRI - INTERACTIONS
   Supabase partagé, cache local et file hors ligne
========================================== */

// ELEMENTS HTML

const sidebar = document.querySelector("#sidebar");
const menuToggle = document.querySelector("#menu-toggle");
const pageContent = document.querySelector("#page-content");
const breadcrumb = document.querySelector("#breadcrumb-current");
const themeToggle = document.querySelector("#theme-toggle");
const themeToggleIcon = document.querySelector("#theme-toggle-icon");
const THEME_STORAGE_KEY = "bingri-theme";
const PROFILE_CACHE_KEY = "bingri-verified-profile-v1";
const MAX_OFFLINE_PROFILE_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const supabase = window.BingriSupabase?.client;
let activeUser = null;
let activeProfile = null;
let sessionMode = "signed-out";
let pendingAuthType = null;
let pendingPasswordUser = null;
let pendingPasswordProfile = null;
let currentPage = "dashboard";
let reportsSnapshot = null;
let reportRange = null;
let assistantConversation = [];
let assistantConversationUser = null;
let companySettings = { id: 1, company_name: "Mon entreprise", currency_label: "FCFA" };

const activeFormSubmissions = new WeakSet();
const formSubmissionIntents = new Map();

function lockFormSubmission(form) {
    if (!form || activeFormSubmissions.has(form)) return null;

    activeFormSubmissions.add(form);
    const controls = Array.from(form.querySelectorAll(
        'button[type="submit"], button:not([type]), input[type="submit"]'
    ));
    const previousDisabledStates = controls.map(control => control.disabled);
    controls.forEach(control => { control.disabled = true; });

    let released = false;
    return () => {
        if (released) return;
        released = true;
        activeFormSubmissions.delete(form);
        controls.forEach((control, index) => {
            control.disabled = previousDisabledStates[index];
        });
    };
}

async function getFormSubmissionIntent(operation, values) {
    const userId = activeUser?.id || null;
    const key = JSON.stringify([userId, operation, values]);
    const previous = formSubmissionIntents.get(key);
    if (previous) return previous;

    let pending = null;
    if (userId) {
        try {
            pending = await BingriData.findPendingSubmission(operation, values, userId);
        } catch {
            // Si la file locale est indisponible, l’envoi normal signalera son erreur.
        }
    }
    const intent = {
        key,
        id: pending?.id || crypto.randomUUID(),
        occurredAt: pending?.occurredAt || new Date().toISOString(),
    };
    formSubmissionIntents.set(key, intent);
    return intent;
}

function clearFormSubmissionIntent(intent) {
    if (intent && formSubmissionIntents.get(intent.key)?.id === intent.id) {
        formSubmissionIntents.delete(intent.key);
    }
}

function clearSettledSubmissionIntents(ids = []) {
    const settledIds = new Set(ids);
    if (!settledIds.size) return;
    for (const [key, intent] of formSubmissionIntents) {
        if (settledIds.has(intent.id)) formSubmissionIntents.delete(key);
    }
}

function applyTheme(theme) {
    const isDark = theme === "dark";
    document.documentElement.dataset.theme = isDark ? "dark" : "light";
    themeToggle?.setAttribute("aria-pressed", String(isDark));
    themeToggle?.setAttribute("aria-label", isDark ? "Activer le thème clair" : "Activer le thème sombre");
    if (themeToggle) themeToggle.title = isDark ? "Passer au thème clair" : "Passer au thème sombre";
    if (themeToggleIcon) themeToggleIcon.textContent = isDark ? "☀" : "◐";
    const label = themeToggle?.querySelector(".theme-toggle-label");
    if (label) label.textContent = isDark ? "Mode clair" : "Mode sombre";
}

try {
    applyTheme(localStorage.getItem(THEME_STORAGE_KEY) === "dark" ? "dark" : "light");
} catch {
    applyTheme("light");
}

themeToggle?.addEventListener("click", () => {
    const nextTheme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    applyTheme(nextTheme);
    try {
        localStorage.setItem(THEME_STORAGE_KEY, nextTheme);
    } catch (error) {
        console.warn("Préférence de thème non enregistrée.", error);
    }
});

const saleDialog = document.querySelector("#sale-dialog");
const saleForm = document.querySelector("#sale-form");


const saleProductSelect = document.querySelector("#sale-product");
const saleQuantityInput = document.querySelector("#sale-quantity");
const saleUnitPriceInput = document.querySelector("#sale-unit-price");
const saleAmountInput = document.querySelector("#sale-amount");

// Charger le catalogue et la liste de clients dans le formulaire de vente.
let saleProducts = [];
let saleClients = [];

async function loadSaleProducts() {
    const productSelect = document.querySelector("#sale-product");

    if (!productSelect) {
        throw new Error("Champ de sélection du produit introuvable.");
    }

    [saleProducts, saleClients] = await Promise.all([getAllProducts(), getAllClients()]);

    productSelect.replaceChildren(new Option("Sélectionner un produit", ""));
    saleProducts.forEach(product => {
        const option = document.createElement("option");
        option.value = product.id;
        option.textContent = `${product.name} | ${formatCurrency(product.sellingPrice)} | Stock : ${product.quantity}${product.syncState === "pending" ? " | En attente" : ""}`;
        option.disabled = navigator.onLine && (Number(product.quantity) <= 0 || product.syncState === "pending");
        productSelect.appendChild(option);
    });

    const clientOptions = document.querySelector("#client-options");
    if (clientOptions) {
        clientOptions.replaceChildren();
        saleClients.forEach(client => {
            const option = document.createElement("option");
            option.value = client.name;
            clientOptions.appendChild(option);
        });
    }
    updateSaleTotal();
}
// Mettre à jour le prix et le montant total
function updateSaleTotal() {
    const product = saleProducts.find(
        item => String(item.id) === saleProductSelect.value
    );

    const quantity = Number(saleQuantityInput.value);

    if (!product || !Number.isInteger(quantity) || quantity < 1) {
        saleUnitPriceInput.value = "";
        saleAmountInput.value = "";
        return;
    }

    saleUnitPriceInput.value = product.sellingPrice;
    saleAmountInput.value = product.sellingPrice * quantity;
}

// Actualiser le calcul lors des changements
saleProductSelect.addEventListener("change", updateSaleTotal);
saleQuantityInput.addEventListener("input", updateSaleTotal);


const originalDashboard = pageContent?.innerHTML ?? "";

// ==========================================
// DONNÉES PARTAGÉES SUPABASE + FILE HORS LIGNE
// ==========================================

async function saveSaleWithStock(sale) {
    return BingriData.createSale(sale, activeUser?.id);
}

async function saveSale(sale) {
    return saveSaleWithStock(sale);
}

async function updateSale(sale) {
    return BingriData.updateSale(sale, activeUser?.id);
}

async function getAllSales() {
    return BingriData.getAllSales();
}

async function getAllCredits() {
    return BingriData.getAllCredits();
}

async function addCreditPayment(creditId, amount, intent) {
    return BingriData.addCreditPayment(creditId, amount, activeUser?.id, intent);
}

async function saveExpense(expense) {
    return BingriData.saveExpense(expense, activeUser?.id);
}

async function getAllExpenses() {
    return BingriData.getAllExpenses();
}

async function updateExpense(expense) {
    return BingriData.updateExpense(expense, activeUser?.id);
}

async function saveProduct(product) {
    return BingriData.saveProduct(product, activeUser?.id);
}

async function getAllProducts() {
    return BingriData.getAllProducts();
}

async function updateProduct(product) {
    return BingriData.updateProduct(product, activeUser?.id);
}

async function getAllClients() {
    return BingriData.getAllClients();
}

async function saveClient(client) {
    return BingriData.saveClient(client, activeUser?.id);
}

async function updateClient(client) {
    return BingriData.updateClient(client, activeUser?.id);
}

async function getCompanySettings() {
    return BingriData.getCompanySettings();
}

async function updateCompanySettings(companyName, currencyLabel) {
    return BingriData.saveCompanySettings(companyName, currencyLabel);
}

async function getAllTeamMembers() {
    return BingriData.getAllTeamMembers();
}

async function inviteMember(email, fullName, role) {
    return BingriData.inviteMember(email, fullName, role);
}

async function updateMember(userId, role, isActive) {
    return BingriData.updateMember(userId, role, isActive);
}

let appAlertDismissTimer = null;
let appAlertHideTimer = null;

function hideAppAlert() {
    const alertBox = document.querySelector("#app-alert");
    if (appAlertDismissTimer) clearTimeout(appAlertDismissTimer);
    appAlertDismissTimer = null;
    if (!alertBox || alertBox.hidden) return;

    alertBox.classList.remove("is-visible");
    if (appAlertHideTimer) clearTimeout(appAlertHideTimer);
    appAlertHideTimer = window.setTimeout(() => {
        alertBox.hidden = true;
        alertBox.replaceChildren();
        alertBox.className = "app-alert";
        appAlertHideTimer = null;
    }, 240);
}

function showAppAlert(message, type = "success") {
    const alertBox = document.querySelector("#app-alert");
    if (!alertBox) return;

    if (appAlertDismissTimer) clearTimeout(appAlertDismissTimer);
    if (appAlertHideTimer) clearTimeout(appAlertHideTimer);
    appAlertDismissTimer = null;
    appAlertHideTimer = null;

    const safeType = ["success", "warning", "error"].includes(type) ? type : "success";
    const icon = document.createElement("span");
    icon.className = "app-alert-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = ({ success: "✓", warning: "!", error: "×" })[safeType];

    const copy = document.createElement("span");
    copy.className = "app-alert-message";
    copy.textContent = String(message ?? "");

    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.className = "app-alert-dismiss";
    dismiss.setAttribute("aria-label", "Fermer la notification");
    dismiss.textContent = "×";
    dismiss.addEventListener("click", hideAppAlert);

    alertBox.replaceChildren(icon, copy, dismiss);
    alertBox.className = `app-alert ${safeType}`;
    alertBox.hidden = false;
    requestAnimationFrame(() => {
        if (!alertBox.hidden) alertBox.classList.add("is-visible");
    });

    const duration = safeType === "error" ? 9000 : safeType === "warning" ? 7500 : 5000;
    appAlertDismissTimer = window.setTimeout(hideAppAlert, duration);
}

function setFormStatus(selector, message, type = "") {
    const element = document.querySelector(selector);
    if (!element) return;
    element.textContent = message;
    element.className = `form-status ${type}`.trim();
}

async function refreshOutboxNotice() {
    const notice = document.querySelector("#sync-notice");
    const text = document.querySelector("#sync-notice-text");
    if (!notice || !text || !activeUser) return;
    try {
        const rows = await BingriData.listOutbox(activeUser.id);
        const pending = rows.filter(row => row.status === "pending").length;
        const rejected = rows.filter(row => row.status === "rejected").length;
        if (!pending && !rejected) {
            notice.hidden = true;
            return;
        }
        const parts = [];
        if (pending) parts.push(`${pending} opération(s) en attente — non confirmées`);
        if (rejected) parts.push(`${rejected} opération(s) refusée(s), à vérifier`);
        text.textContent = `${parts.join(" · ")}. Les éléments en attente ne sont pas comptés dans les rapports.`;
        notice.hidden = false;
    } catch (error) {
        console.warn("File locale indisponible.", error);
    }
}

function operationLabel(type) {
    return ({
        sale: "Vente",
        sale_update: "Modification de vente",
        credit_payment: "Versement de crédit",
        expense_create: "Nouvelle dépense",
        expense_update: "Modification de dépense",
        product_create: "Nouveau produit",
        product_update: "Modification de produit",
        client_create: "Nouveau client",
        client_update: "Modification de client",
    })[type] || "Opération";
}

async function openOutboxDialog() {
    if (!activeUser) return;
    const dialog = document.querySelector("#outbox-dialog");
    const list = document.querySelector("#outbox-list");
    if (!dialog || !list) return;
    try {
        const rows = (await BingriData.listOutbox(activeUser.id)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        list.replaceChildren();
        if (!rows.length) {
            const empty = document.createElement("p");
            empty.textContent = "La file de cet utilisateur est vide.";
            list.appendChild(empty);
        }
        rows.forEach(operation => {
            const card = document.createElement("article");
            card.className = `outbox-item ${operation.status === "rejected" ? "error" : "pending"}`;
            const title = document.createElement("strong");
            title.textContent = `${operationLabel(operation.type)} — ${operation.status === "rejected" ? "Refusée par le serveur" : "En attente, non confirmée"}`;
            const detail = document.createElement("p");
            detail.textContent = `Saisie locale : ${new Date(operation.createdAt).toLocaleString("fr-FR")}`;
            card.append(title, detail);
            if (operation.lastError) {
                const error = document.createElement("p");
                error.textContent = `Motif : ${operation.lastError}`;
                card.appendChild(error);
            }
            if (operation.status === "rejected") {
                const remove = document.createElement("button");
                remove.type = "button";
                remove.className = "text-button dismiss-outbox-item";
                remove.dataset.id = operation.id;
                remove.textContent = "Retirer de la file locale";
                card.appendChild(remove);
            }
            list.appendChild(card);
        });
        if (!dialog.open) dialog.showModal();
    } catch (error) {
        showAppAlert(error.message || "Impossible de lire la file locale.", "error");
    }
}

document.addEventListener("click", async event => {
    const button = event.target.closest(".add-credit-payment");
    const closeButton = event.target.closest("#close-payment-dialog");

    const dialog = document.querySelector("#payment-dialog");

    if (closeButton) {
        dialog?.close();
        return;
    }

    if (!button) return;

    const credits = await getAllCredits();

    const credit = credits.find(
        item => String(item.id) === button.dataset.creditId
    );

    if (!credit) {
        alert("Crédit introuvable.");
        return;
    }

    document.querySelector("#payment-credit-id").value = credit.id;

    document.querySelector("#payment-client").textContent =
        `Client : ${credit.client}`;

    document.querySelector("#payment-remaining").textContent =
        `Reste à payer : ${formatCurrency(credit.remainingAmount)}`;

    document.querySelector("#payment-amount").value = "";

    dialog.showModal();
});


document.querySelector("#payment-form")?.addEventListener(
    "submit",
    async event => {
        event.preventDefault();
        const form = event.currentTarget;
        const release = lockFormSubmission(form);
        if (!release) return;

        try {
            const creditId = document.querySelector("#payment-credit-id").value;
            const amount = Number(document.querySelector("#payment-amount").value);
            const intent = await getFormSubmissionIntent("credit-payment", { creditId, amount });
            const result = await addCreditPayment(creditId, amount, intent);
            document.querySelector("#payment-dialog").close();
            await renderCreditsPage();
            await refreshOutboxNotice();
            if (result.status === "confirmed") clearFormSubmissionIntent(intent);
            if (result.status === "pending") {
                showAppAlert("Versement saisi hors ligne : en attente, non confirmé. Le solde ne sera mis à jour qu’après validation du serveur.", "warning");
            } else {
                showAppAlert("Versement confirmé par le serveur.", "success");
            }
        } catch (error) {
            console.error("Erreur de versement :", error);
            showAppAlert(error.message || "Versement impossible.", "error");
        } finally {
            release();
        }
    }
);


// ==========================================
// AFFICHAGE DU CATALOGUE PRODUITS
// ==========================================

function confirmedRows(rows) {
    return rows.flatMap(row => row.syncState === "pending"
        ? (row.pendingBefore ? [row.pendingBefore] : [])
        : [row]);
}

function escapeHTML(value) {
    return String(value).replace(/[&<>"']/g, character => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;"
    })[character]);
}

async function renderProductsPage() {
    const products = await getAllProducts();

    const confirmedProducts = confirmedRows(products);
    const totalProducts = confirmedProducts.length;
    const totalQuantity = confirmedProducts.reduce(
        (total, product) => total + Number(product.quantity || 0),
        0
    );
    const lowStock = confirmedProducts.filter(
        product => Number(product.quantity) <= Number(product.lowStockThreshold ?? 5)
    ).length;

    pageContent.innerHTML = `
        <section class="welcome-section">
            <div>
                <span class="eyebrow">GESTION / INVENTAIRE</span>
                <h1>Produits <em>& stock.</em></h1>
                <p>Gardez le contrôle sur votre catalogue et vos disponibilités.</p>
            </div>
        </section>

        <section class="metrics-grid">
            <article class="metric-card">
                <span class="metric-label">RÉFÉRENCES PRODUITS</span>
                <strong>${totalProducts}</strong>
                <span class="metric-note">Produits enregistrés</span>
            </article>

            <article class="metric-card">
                <span class="metric-label">UNITÉS EN STOCK</span>
                <strong>${totalQuantity}</strong>
                <span class="metric-note">Quantité totale disponible</span>
            </article>

            <article class="metric-card">
                <span class="metric-label">STOCKS FAIBLES</span>
                <strong>${lowStock}</strong>
                <span class="metric-note">5 unités ou moins</span>
            </article>
        </section>

        <section class="panel">
            <div class="panel-heading">
                <div>
                    <span class="eyebrow">INVENTAIRE</span>
                    <h2>Catalogue des produits</h2>
                </div>
                <button class="primary-button" id="add-product">
                   ＋ Ajouter un produit
                </button>
            </div>

            <div class="table-wrapper">
                <table>
                    <thead>
                        <tr>
                            <th>Produit</th>
                            <th>Référence</th>
                            <th>Prix de vente</th>
                            <th>Quantité</th>
                            <th>État du stock</th>
                            <th>Actions</th>
                        </tr>
                    </thead>

                    <tbody>
                        ${products.length === 0
            ? `<tr>
                                    <td colspan="6">
                                        Aucun produit enregistré pour le moment.
                                    </td>
                                   </tr>`
            : products.map(product => {
                const quantity = Number(product.quantity);
                const stockStatus = product.syncState === "pending"
                    ? "En attente — non confirmé"
                    : quantity <= Number(product.lowStockThreshold ?? 5)
                        ? "Stock faible"
                        : "Disponible";

                return `
    <tr>
        <td>${escapeHTML(product.name)}</td>
        <td>${escapeHTML(product.reference || "—")}</td>
        <td>${escapeHTML(formatCurrency(product.sellingPrice))}</td>
        <td>${quantity}</td>
        <td>
            <span class="status ${product.syncState === "pending" || quantity <= Number(product.lowStockThreshold ?? 5) ? "pending" : "paid"}">
                ${stockStatus}
            </span>
        </td>
        <td>
            <button type="button"
                class="edit-product"
                data-id="${escapeHTML(String(product.id))}"
                ${product.syncState === "pending" ? "disabled title=\"En attente de validation serveur\"" : ""}>
                Modifier
            </button>
        </td>
    </tr>
`;
            }).join("")
        }
                    </tbody>
                </table>
            </div>
        </section>

        <dialog id="product-dialog" class="sale-dialog">
    <form id="product-form" class="dialog-form">

        <div class="panel-heading">
            <div>
                <span class="eyebrow">INVENTAIRE</span>
                <h2 id="product-dialog-title">Nouveau produit</h2>
            </div>

            <button type="button" id="close-product-dialog" aria-label="Fermer">
                ✕
            </button>
        </div>

        <label>
            Nom du produit
            <input type="text" name="name" required
                placeholder="Ex : Ordinateur Lenovo">
        </label>

        <label>
            Référence
            <input type="text" name="reference" required
                placeholder="Ex : LEN-001">
        </label>

        <label>
            Prix d'achat (<span class="currency-label">FCFA</span>)
            <input type="number" name="purchasePrice"
                min="0" step="1" required>
        </label>

        <label>
            Prix de vente (<span class="currency-label">FCFA</span>)
            <input type="number" name="sellingPrice"
                min="1" step="1" required>
        </label>

        <label>
            Quantité initiale
            <input type="number" name="quantity"
                min="0" step="1" required>
        </label>

        <div class="dialog-actions">
            <button type="button" id="cancel-product">
                Annuler
            </button>

            <button type="submit" class="primary-button" id="save-product">
                Enregistrer le produit
            </button>
        </div>

    </form>
</dialog>

    `;
    updateCurrencyLabels();
}


async function renderCreditsPage() {
    const credits = await getAllCredits();

    pageContent.innerHTML = `
        <section class="welcome-section">
            <div>
                <h1>Crédits clients</h1>
                <p>Suivez les dettes et les remboursements de vos clients.</p>
            </div>
        </section>

        <section class="panel">
            <div class="panel-heading">
                <div>
                    <h2>Suivi des crédits</h2>
                    <p>${credits.length} dossier(s) enregistré(s)</p>
                </div>
            </div>

            <div class="table-container">
                <table>
                    <thead>
                        <tr>
                            <th>Client</th>
                            <th>Montant initial</th>
                            <th>Déjà payé</th>
                            <th>Reste à payer</th>
                            <th>Statut</th>
                            <th>Actions</th>
                        </tr>
                    </thead>
                    <tbody id="credits-table-body"></tbody>
                </table>
            </div>
        </section>
    `;

    const tableBody = document.querySelector("#credits-table-body");

    if (credits.length === 0) {
        const row = document.createElement("tr");
        const cell = document.createElement("td");

        cell.colSpan = 6;
        cell.textContent = "Aucun crédit client enregistré.";

        row.appendChild(cell);
        tableBody.appendChild(row);
        return;
    }

    credits.forEach(credit => {
        const row = document.createElement("tr");

        const values = [
            credit.client,
            `${formatCurrency(credit.initialAmount)}`,
            `${formatCurrency(credit.paidAmount)}`,
            `${formatCurrency(credit.remainingAmount)}`
        ];

        values.forEach(value => {
            const cell = document.createElement("td");
            cell.textContent = value;
            row.appendChild(cell);
        });

        const statusCell = document.createElement("td");

        const actionCell = document.createElement("td");

        if (credit.status !== "paid") {
            const paymentButton = document.createElement("button");
            paymentButton.type = "button";
            paymentButton.textContent = "Enregistrer un versement";
            paymentButton.className = "secondary-button add-credit-payment";
            paymentButton.dataset.creditId = credit.id;
            actionCell.appendChild(paymentButton);
        } else {
            actionCell.textContent = "Aucune action";
        }

        const status = document.createElement("span");
        status.textContent = credit.status === "paid" ? "Soldé" : "En attente";
        status.className = credit.status === "paid" ? "status paid" : "status pending";
        statusCell.appendChild(status);

        row.appendChild(statusCell);
        row.appendChild(actionCell);

        tableBody.appendChild(row);
    });
}

function localDateInputValue(date = new Date()) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
}

function createExpenseDialog() {
    const existingDialog = document.querySelector("#expense-dialog");

    if (existingDialog) existingDialog.remove();

    const dialog = document.createElement("dialog");

    dialog.id = "expense-dialog";
    dialog.className = "sale-dialog";

    dialog.innerHTML = `
        <form id="expense-form" class="dialog-form">

            <div class="panel-heading">
                <div>
                    <span class="eyebrow">GESTION FINANCIÈRE</span>
                    <h2>Nouvelle dépense</h2>
                </div>

                <button type="button" id="close-expense-dialog" aria-label="Fermer">
                    ✕
                </button>
            </div>

            <label>
                Description
                <input
                    type="text"
                    name="description"
                    placeholder="Ex : Achat de fournitures"
                    required
                >
            </label>

            <label>
                Catégorie
                <select name="category" required>
                    <option value="">Choisir une catégorie</option>
                    <option value="Transport">Transport</option>
                    <option value="Loyer">Loyer</option>
                    <option value="Électricité">Électricité</option>
                    <option value="Eau">Eau</option>
                    <option value="Fournitures">Fournitures</option>
                    <option value="Salaires">Salaires</option>
                    <option value="Achats marchandises">Achats marchandises</option>
                    <option value="Entretien">Entretien</option>
                    <option value="Autres">Autres</option>
                </select>
            </label>

            <label>
                Montant (<span class="currency-label">FCFA</span>)
                <input
                    type="number"
                    name="amount"
                    min="1"
                    step="1"
                    placeholder="Ex : 15000"
                    required
                >
            </label>

            <label>
                Date de la dépense
                <input
                    type="date"
                    name="date"
                    required
                    value="${localDateInputValue()}"
                >
            </label>

            <div class="dialog-actions">
                <button type="button" id="cancel-expense">
                    Annuler
                </button>

                <button type="submit" class="primary-button">
                    Enregistrer la dépense
                </button>
            </div>

        </form>
    `;

    document.body.appendChild(dialog);
    updateCurrencyLabels();

    return dialog;
}

// ==========================================
// AFFICHAGE DU MODULE DEPENSES
// ==========================================

async function renderExpensesPage() {
    const expenses = await getAllExpenses();

    const confirmedExpenses = confirmedRows(expenses);
    const totalExpenses = confirmedExpenses.reduce(
        (total, expense) => total + Number(expense.amount),
        0
    );

    pageContent.innerHTML = `
        <section class="welcome-section">
            <div>
                <span class="eyebrow">GESTION / FINANCES</span>
                <h1>Dépenses <em>& charges.</em></h1>
                <p>Gardez une vision claire des sorties d'argent de votre entreprise.</p>
            </div>
        </section>

        <section class="metrics-grid">

            <article class="metric-card">
                <span class="metric-label">DÉPENSES TOTALES</span>
                <strong>${escapeHTML(formatCurrency(totalExpenses))}</strong>
                <span class="metric-note">Montant cumulé</span>
            </article>

            <article class="metric-card">
                <span class="metric-label">OPÉRATIONS</span>
                <strong>${confirmedExpenses.length}</strong>
                <span class="metric-note">Dépenses confirmées par le serveur</span>
            </article>

        </section>

        <section class="panel">

            <div class="panel-heading">
                <div>
                    <span class="eyebrow">SUIVI FINANCIER</span>
                    <h2>Historique des dépenses</h2>
                </div>

                <button class="primary-button" id="add-expense">
                    ＋ Nouvelle dépense
                </button>
            </div>

            <div class="table-wrapper">
                <table>
                    <thead>
                        <tr>
                            <th>Description</th>
                            <th>Catégorie</th>
                            <th>Date</th>
                            <th>Montant</th>
                            <th>Actions</th>
                        </tr>
                    </thead>

                    <tbody>
                        ${expenses.length === 0
                            ? `
                                <tr>
                                    <td colspan="5">
                                        Aucune dépense enregistrée.
                                    </td>
                                </tr>
                            `
                            : expenses.map(expense => `
                                <tr>
                                    <td>${escapeHTML(expense.description)}${expense.syncState === "pending" ? ' <span class="status pending">En attente — non confirmé</span>' : ""}</td>
                                    <td>${escapeHTML(expense.category)}</td>
                                    <td>${new Date(expense.date).toLocaleDateString("fr-FR")}</td>
                                    <td>${escapeHTML(formatCurrency(expense.amount))}</td>
                                    <td>
                                        <button class="edit-expense"
                                            data-id="${escapeHTML(expense.id)}"
                                            ${expense.syncState === "pending" ? "disabled title=\"En attente de validation serveur\"" : ""}>
                                            Modifier
                                        </button>
                                    </td>
                                </tr>
                            `).join("")
                        }
                    </tbody>
                </table>
            </div>

        </section>

    `;
    updateCurrencyLabels();
}



// ==========================================
// CLIENTS, VENTES, PARAMÈTRES ET COMPTES
// ==========================================

async function renderClientsPage() {
    const clients = await getAllClients();
    pageContent.innerHTML = `
        <section class="welcome-section">
            <div><span class="eyebrow">GESTION / RELATION CLIENT</span><h1>Clients <em>& suivi.</em></h1>
                <p>Retrouvez et mettez à jour les coordonnées de votre clientèle.</p></div>
            <button class="primary-button" id="add-client">＋ Nouveau client</button>
        </section>
        <section class="panel">
            <div class="panel-heading"><div><span class="eyebrow">RÉPERTOIRE PARTAGÉ</span><h2>Clients</h2></div>
                <span class="metric-note">${clients.length} fiche(s) · données communes à l’entreprise</span></div>
            <div class="table-wrapper"><table><thead><tr><th>Nom</th><th>Téléphone</th><th>E-mail</th><th>Notes</th><th>État</th><th>Action</th></tr></thead>
                <tbody>${clients.length ? clients.map(client => `
                    <tr><td>${escapeHTML(client.name)}</td><td>${escapeHTML(client.phone || "—")}</td>
                    <td>${escapeHTML(client.email || "—")}</td><td>${escapeHTML(client.notes || "—")}</td>
                    <td>${client.syncState === "pending" ? '<span class="status pending">En attente — non confirmé</span>' : '<span class="status paid">Serveur</span>'}</td>
                    <td><button type="button" class="edit-client" data-id="${escapeHTML(client.id)}" ${client.syncState === "pending" ? 'disabled title="En attente de validation serveur"' : ""}>Modifier</button></td></tr>
                `).join("") : '<tr><td colspan="6">Aucun client enregistré.</td></tr>'}</tbody>
            </table></div>
        </section>
        <dialog id="client-dialog" class="sale-dialog"><form id="client-form" class="dialog-form">
            <div class="dialog-heading"><div><span class="eyebrow">RÉPERTOIRE CLIENT</span><h2 id="client-dialog-title">Nouveau client</h2></div>
                <button type="button" id="close-client-dialog" class="close-button" aria-label="Fermer">×</button></div>
            <label>Nom complet<input name="name" maxlength="160" required></label>
            <label>Téléphone<input name="phone" type="tel" maxlength="40"></label>
            <label>E-mail<input name="email" type="email" maxlength="254"></label>
            <label>Notes<textarea name="notes" maxlength="2000" rows="3"></textarea></label>
            <div class="dialog-actions"><button type="button" id="cancel-client">Annuler</button><button type="submit" class="primary-button">Enregistrer</button></div>
        </form></dialog>`;
}

async function renderSalesPage() {
    const sales = await getAllSales();
    pageContent.innerHTML = `
        <section class="welcome-section"><div><span class="eyebrow">GESTION / TRANSACTIONS</span><h1>Ventes <em>& encaissements.</em></h1>
            <p>Le serveur valide les ventes et le stock. Les modifications en attente sont marquées et exclues des totaux tant qu’elles ne sont pas confirmées.</p></div>
            <button class="primary-button" id="new-sale">＋ Enregistrer une vente</button></section>
        <section class="panel"><div class="panel-heading"><div><span class="eyebrow">HISTORIQUE PARTAGÉ</span><h2>Ventes</h2></div><span>${confirmedRows(sales).length} opération(s) confirmée(s)</span></div>
            <div class="table-wrapper"><table><thead><tr><th>Opération</th><th>Client</th><th>Date</th><th>Montant</th><th>Statut</th><th>Action</th></tr></thead><tbody id="sales-table-body"></tbody></table></div>
        </section>`;
    const tbody = document.querySelector("#sales-table-body");
    if (!sales.length) {
        const row = document.createElement("tr");
        const cell = document.createElement("td");
        cell.colSpan = 6;
        cell.textContent = "Aucune vente enregistrée sur le serveur.";
        row.appendChild(cell);
        tbody?.appendChild(row);
    } else {
        tbody?.replaceChildren(...sales.map(sale => createSaleRow(sale, true)));
    }
}

function reportDateKey(value) {
    if (!value) return "";
    const raw = String(value);
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "" : localDateInputValue(date);
}

function reportDateLabel(value) {
    const key = reportDateKey(value);
    if (!key) return "—";
    return new Date(`${key}T12:00:00`).toLocaleDateString("fr-FR", {
        day: "numeric", month: "short", year: "numeric",
    });
}

function filterReportRows(rows, dateField, start, end) {
    return rows.filter(row => {
        const day = reportDateKey(row[dateField]);
        return day && day >= start && day <= end;
    });
}

function reportCurrencyText(amount) {
    return escapeHTML(formatCurrency(Number(amount) || 0));
}

function groupReportValues(rows, labelFor, valueFor) {
    const grouped = new Map();
    for (const row of rows) {
        const label = String(labelFor(row) || "Non précisé");
        const current = grouped.get(label) || { label, value: 0, count: 0 };
        current.value += Number(valueFor(row)) || 0;
        current.count += 1;
        grouped.set(label, current);
    }
    return Array.from(grouped.values()).sort((a, b) => b.value - a.value);
}

function renderReportBars(items, emptyMessage = "Aucune donnée confirmée sur cette période.") {
    if (!items.length) return `<p class="report-empty">${escapeHTML(emptyMessage)}</p>`;
    const maximum = Math.max(1, ...items.map(item => Number(item.value) || 0));
    return `<div class="report-bars">${items.map(item => {
        const value = Number(item.value) || 0;
        const width = value > 0 ? Math.max(3, Math.min(100, value / maximum * 100)) : 0;
        const display = item.display || reportCurrencyText(value);
        return `<div class="report-bar-row">
            <div class="report-bar-heading"><strong>${escapeHTML(item.label)}</strong><span>${escapeHTML(display)}</span></div>
            <div class="report-bar-track" aria-hidden="true"><span style="width:${width.toFixed(1)}%"></span></div>
            ${item.meta ? `<small>${escapeHTML(item.meta)}</small>` : ""}
        </div>`;
    }).join("")}</div>`;
}

function last30DayReportRange() {
    const endDate = new Date();
    const startDate = new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate() - 29);
    return { start: localDateInputValue(startDate), end: localDateInputValue(endDate) };
}

function renderReportsContent() {
    if (!reportsSnapshot || !reportRange) return;
    const { start, end } = reportRange;
    const sales = filterReportRows(reportsSnapshot.sales, "date", start, end);
    const expenses = filterReportRows(reportsSnapshot.expenses, "date", start, end);
    const creditsInPeriod = filterReportRows(reportsSnapshot.credits, "createdAt", start, end);
    const salesTotal = sales.reduce((sum, row) => sum + (Number(row.amount) || 0), 0);
    const expensesTotal = expenses.reduce((sum, row) => sum + (Number(row.amount) || 0), 0);
    const creditsIssued = creditsInPeriod.reduce((sum, row) => sum + (Number(row.initialAmount) || 0), 0);
    const outstandingCredits = reportsSnapshot.credits
        .filter(row => row.status !== "paid")
        .reduce((sum, row) => sum + (Number(row.remainingAmount) || 0), 0);
    const stockUnits = reportsSnapshot.products.reduce((sum, row) => sum + (Number(row.quantity) || 0), 0);
    const lowStockCount = reportsSnapshot.products.filter(row =>
        Number(row.quantity) <= Number(row.lowStockThreshold ?? 5)
    ).length;

    const paymentBreakdown = groupReportValues(sales, row => row.payment || "Non précisé", row => row.amount);
    const paymentTotal = paymentBreakdown.reduce((sum, row) => sum + row.value, 0);
    paymentBreakdown.forEach(row => {
        row.meta = `${paymentTotal ? Math.round(row.value / paymentTotal * 100) : 0} % des ventes`;
    });

    const expenseBreakdown = groupReportValues(expenses, row => row.category || "Autres", row => row.amount);
    const expenseTotal = expenseBreakdown.reduce((sum, row) => sum + row.value, 0);
    expenseBreakdown.forEach(row => {
        row.meta = `${expenseTotal ? Math.round(row.value / expenseTotal * 100) : 0} % des dépenses`;
    });

    const productGroups = new Map();
    for (const sale of sales) {
        const key = String(sale.productId || sale.productName || "produit-inconnu");
        const product = productGroups.get(key) || {
            label: sale.productName || "Produit sans nom", value: 0, quantity: 0,
        };
        product.value += Number(sale.amount) || 0;
        product.quantity += Number(sale.quantity) || 0;
        productGroups.set(key, product);
    }
    const topProducts = Array.from(productGroups.values())
        .sort((a, b) => b.value - a.value)
        .slice(0, 5)
        .map(item => ({ ...item, meta: `${item.quantity} unité(s) vendue(s)` }));
    const creditBreakdown = groupReportValues(
        creditsInPeriod,
        row => row.status === "paid" ? "Soldé" : "En cours",
        row => row.initialAmount,
    );
    creditBreakdown.forEach(row => {
        row.meta = `${row.count} dossier(s) accordé(s) sur la période`;
    });
    const lowStockProducts = reportsSnapshot.products
        .filter(row => Number(row.quantity) <= Number(row.lowStockThreshold ?? 5))
        .sort((a, b) => Number(a.quantity) - Number(b.quantity))
        .slice(0, 8)
        .map(row => ({
            label: row.name || "Produit sans nom",
            value: Number(row.quantity) || 0,
            display: `${Number(row.quantity) || 0} unité(s)`,
            meta: `Seuil de réapprovisionnement : ${Number(row.lowStockThreshold ?? 5)}`,
        }));

    const operations = [
        ...sales.map(row => ({
            date: row.date, type: "Vente", detail: row.productName || "Vente",
            context: row.client || "—", amount: Number(row.amount) || 0,
        })),
        ...expenses.map(row => ({
            date: row.date, type: "Dépense", detail: row.description || "Dépense",
            context: row.category || "—", amount: Number(row.amount) || 0,
        })),
    ].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()).slice(0, 8);

    pageContent.innerHTML = `
        <section class="welcome-section">
            <div>
                <span class="eyebrow">ANALYSE / PILOTAGE</span>
                <h1>Rapports <em>& activité.</em></h1>
                <p>Ventes, dépenses, crédits et stock — les opérations en attente restent exclues.</p>
            </div>
            <button type="button" class="secondary-button" id="export-report">Télécharger les opérations CSV</button>
        </section>

        <section class="panel report-filter-panel">
            <div class="panel-heading">
                <div><span class="eyebrow">PÉRIODE D’ANALYSE</span><h2>Choisir une période</h2></div>
                <span class="status paid">Données confirmées</span>
            </div>
            <form id="report-filters" class="report-filters">
                <label>Du<input type="date" name="start" required value="${escapeHTML(start)}"></label>
                <label>Au<input type="date" name="end" required value="${escapeHTML(end)}"></label>
                <button type="submit" class="primary-button">Appliquer</button>
                <button type="button" class="secondary-button" id="reset-report-filters">30 derniers jours</button>
            </form>
            <p id="report-status" class="form-status" role="status" aria-live="polite"></p>
            <p class="report-data-note">Le stock et le solde des crédits sont des instantanés actuels; les ventes, dépenses et crédits accordés suivent la période choisie.</p>
        </section>

        <section class="metrics-grid report-metrics" aria-label="Indicateurs de la période">
            <article class="metric-card"><span class="metric-label">VENTES CONFIRMÉES</span><strong id="report-sales-total">${reportCurrencyText(salesTotal)}</strong><span class="metric-note">${sales.length} opération(s) · période choisie</span></article>
            <article class="metric-card"><span class="metric-label">DÉPENSES CONFIRMÉES</span><strong id="report-expenses-total">${reportCurrencyText(expensesTotal)}</strong><span class="metric-note">${expenses.length} opération(s) · période choisie</span></article>
            <article class="metric-card"><span class="metric-label">CRÉDITS ACCORDÉS</span><strong>${reportCurrencyText(creditsIssued)}</strong><span class="metric-note">${creditsInPeriod.length} dossier(s) créé(s) sur la période</span></article>
            <article class="metric-card"><span class="metric-label">SOLDE CLIENTS À CRÉDIT</span><strong>${reportCurrencyText(outstandingCredits)}</strong><span class="metric-note">Tous les dossiers encore ouverts</span></article>
            <article class="metric-card"><span class="metric-label">UNITÉS EN STOCK</span><strong>${stockUnits}</strong><span class="metric-note">${lowStockCount} référence(s) au seuil ou en dessous · instantané</span></article>
        </section>

        <section class="report-grid">
            <article class="panel report-panel">
                <div class="panel-heading"><div><span class="eyebrow">VENTES</span><h2>Ventes par mode de paiement</h2></div><span>${sales.length} opération(s)</span></div>
                ${renderReportBars(paymentBreakdown)}
            </article>
            <article class="panel report-panel">
                <div class="panel-heading"><div><span class="eyebrow">CHARGES</span><h2>Dépenses par catégorie</h2></div><span>${expenses.length} opération(s)</span></div>
                ${renderReportBars(expenseBreakdown)}
            </article>
            <article class="panel report-panel">
                <div class="panel-heading"><div><span class="eyebrow">PRODUITS</span><h2>Meilleures ventes</h2></div><span>Top 5 · période choisie</span></div>
                ${renderReportBars(topProducts, "Aucune vente confirmée sur cette période.")}
            </article>
            <article class="panel report-panel">
                <div class="panel-heading"><div><span class="eyebrow">CRÉDITS</span><h2>Dossiers accordés</h2></div><span>${creditsInPeriod.length} dossier(s) · période choisie</span></div>
                ${renderReportBars(creditBreakdown, "Aucun crédit accordé sur cette période.")}
            </article>
            <article class="panel report-panel">
                <div class="panel-heading"><div><span class="eyebrow">STOCK</span><h2>Références à surveiller</h2></div><span>${lowStockCount} au seuil ou en dessous</span></div>
                ${renderReportBars(lowStockProducts, "Aucune référence au seuil de réapprovisionnement.")}
            </article>
            <article class="panel report-panel report-operations-panel">
                <div class="panel-heading"><div><span class="eyebrow">JOURNAL</span><h2>Opérations récentes</h2></div><span>Ventes et dépenses confirmées</span></div>
                <div class="table-wrapper"><table><thead><tr><th>Date</th><th>Type</th><th>Détail</th><th>Client / catégorie</th><th>Montant</th><th>État</th></tr></thead><tbody>
                    ${operations.length ? operations.map(row => `<tr><td>${escapeHTML(reportDateLabel(row.date))}</td><td>${escapeHTML(row.type)}</td><td>${escapeHTML(row.detail)}</td><td>${escapeHTML(row.context)}</td><td>${reportCurrencyText(row.amount)}</td><td><span class="status paid">Confirmée</span></td></tr>`).join("") : '<tr><td colspan="6">Aucune opération confirmée sur cette période.</td></tr>'}
                </tbody></table></div>
            </article>
        </section>`;
}

async function renderReportsPage() {
    const [sales, expenses, products, credits] = await Promise.all([
        getAllSales(), getAllExpenses(), getAllProducts(), getAllCredits(),
    ]);
    reportsSnapshot = {
        sales: confirmedRows(sales),
        expenses: confirmedRows(expenses),
        products: confirmedRows(products),
        credits: confirmedRows(credits),
    };
    reportRange = last30DayReportRange();
    renderReportsContent();
}

function exportReportCsv() {
    if (!reportsSnapshot || !reportRange) return showAppAlert("Les données du rapport ne sont pas prêtes.", "error");
    const sales = filterReportRows(reportsSnapshot.sales, "date", reportRange.start, reportRange.end);
    const expenses = filterReportRows(reportsSnapshot.expenses, "date", reportRange.start, reportRange.end);
    const credits = filterReportRows(reportsSnapshot.credits, "createdAt", reportRange.start, reportRange.end);
    const rows = [
        ["Date", "Type", "Détail", "Client / catégorie", "Quantité", "Mode de paiement", "Montant", "État"],
        ...sales.map(row => [reportDateKey(row.date), "Vente", row.productName || "Vente", row.client || "—", row.quantity ?? "", row.payment || "—", row.amount, "Confirmée"]),
        ...expenses.map(row => [reportDateKey(row.date), "Dépense", row.description || "Dépense", row.category || "—", "", "", row.amount, "Confirmée"]),
        ...credits.map(row => [reportDateKey(row.createdAt), "Crédit accordé", "Crédit client", row.client || "—", "", "", row.initialAmount, "Confirmé"]),
    ].slice(1).sort((a, b) => a[0].localeCompare(b[0]));
    if (!rows.length) return showAppAlert("Aucune opération confirmée à exporter sur cette période.", "warning");

    const csvField = value => {
        const text = String(value ?? "");
        const formulaSafeText = typeof value === "number" && Number.isFinite(value)
            ? text
            : /^[\s\uFEFF]*[=+\-@]/.test(text)
                ? `'${text}`
                : text;
        return `"${formulaSafeText.replace(/"/g, '""')}"`;
    };
    const csv = "\uFEFF" + [
        ["Date", "Type", "Détail", "Client / catégorie", "Quantité", "Mode de paiement", "Montant", "État"],
        ...rows,
    ].map(row => row.map(csvField).join(";")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `bingri-rapport-${reportRange.start}-${reportRange.end}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showAppAlert(`${rows.length} ligne(s) confirmée(s) exportée(s) en CSV.`, "success");
}

document.addEventListener("submit", event => {
    const form = event.target;
    if (!form.matches("#report-filters")) return;
    event.preventDefault();
    const start = form.elements.start.value;
    const end = form.elements.end.value;
    if (!start || !end || start > end) {
        setFormStatus("#report-status", "Choisis une période valide : la date de début doit précéder la date de fin.", "error");
        return;
    }
    reportRange = { start, end };
    setFormStatus("#report-status", "Période du rapport mise à jour.", "success");
    renderReportsContent();
});

document.addEventListener("click", event => {
    if (event.target.closest("#reset-report-filters")) {
        reportRange = last30DayReportRange();
        renderReportsContent();
        setFormStatus("#report-status", "Affichage des 30 derniers jours.", "success");
    }
    if (event.target.closest("#export-report")) exportReportCsv();
});

function renderAssistantConversation({ pending = false } = {}) {
    const container = document.querySelector("#assistant-messages");
    if (!container) return;
    container.replaceChildren();

    const messages = assistantConversation.slice(-10);
    if (!messages.length) {
        const greeting = document.createElement("article");
        greeting.className = "assistant-message assistant-message-ai";
        const label = document.createElement("strong");
        label.textContent = "Assistant Bingri";
        const text = document.createElement("p");
        text.textContent = "Bonjour ! Je peux analyser les ventes, dépenses, crédits et stocks confirmés. Que souhaites-tu savoir ?";
        greeting.append(label, text);
        container.appendChild(greeting);
    }

    for (const message of messages) {
        const item = document.createElement("article");
        item.className = `assistant-message ${message.role === "user" ? "assistant-message-user" : "assistant-message-ai"}`;
        const label = document.createElement("strong");
        label.textContent = message.role === "user" ? "Vous" : "Assistant Bingri";
        const text = document.createElement("p");
        text.textContent = String(message.content || "");
        item.append(label, text);
        container.appendChild(item);
    }

    if (pending) {
        const loading = document.createElement("article");
        loading.className = "assistant-message assistant-message-ai assistant-message-loading";
        loading.setAttribute("aria-label", "Réponse en cours de préparation");
        const text = document.createElement("p");
        text.textContent = "J’analyse les données confirmées…";
        loading.appendChild(text);
        container.appendChild(loading);
    }
    container.scrollTop = container.scrollHeight;
}

function renderIntelligencePage() {
    const userId = activeUser?.id || null;
    if (assistantConversationUser !== userId) {
        assistantConversation = [];
        assistantConversationUser = userId;
    }
    pageContent.innerHTML = `
        <section class="welcome-section">
            <div>
                <span class="eyebrow">ASSISTANCE / ANALYSE</span>
                <h1>Intelligence <em>& IA.</em></h1>
                <p>Pose une question sur l’activité de ton entreprise et ses données confirmées.</p>
            </div>
            <button type="button" class="secondary-button" id="clear-assistant-conversation">Nouvelle conversation</button>
        </section>
        <section class="assistant-layout">
            <article class="panel assistant-chat-panel">
                <div class="assistant-chat-heading">
                    <div><span class="eyebrow">ASSISTANT BINGRI</span><h2>Comment puis-je t’aider ?</h2></div>
                    <span class="assistant-online-badge"><span></span> Données confirmées</span>
                </div>
                <div id="assistant-messages" class="assistant-messages" role="log" aria-live="polite" aria-label="Conversation avec l’assistant"></div>
                <form id="assistant-form" class="assistant-form">
                    <label for="assistant-prompt">Ta question</label>
                    <textarea id="assistant-prompt" name="message" rows="3" maxlength="1200" required placeholder="Ex. Quels produits sont les plus vendus ce mois-ci ?"></textarea>
                    <div class="assistant-compose-footer">
                        <small id="assistant-char-count">0 / 1 200</small>
                        <button type="submit" class="primary-button">Envoyer <span aria-hidden="true">↗</span></button>
                    </div>
                    <p id="assistant-status" class="form-status" role="status" aria-live="polite"></p>
                </form>
                <p class="assistant-privacy-note">Ventes et dépenses : 90 derniers jours; crédits et stock : état actuel. Aucun nom, téléphone, e-mail ou note client n’est transmis. Limite : 40 questions par jour.</p>
            </article>
            <aside class="panel assistant-side-panel">
                <span class="eyebrow">POUR COMMENCER</span>
                <h2>Essaie une question</h2>
                <div class="assistant-suggestions">
                    <button type="button" data-assistant-prompt="Quels produits ont généré le plus de ventes sur les 30 derniers jours ?">Quels produits se vendent le mieux ?</button>
                    <button type="button" data-assistant-prompt="Quels produits sont au seuil de réapprovisionnement et quelles quantités dois-je vérifier ?">Quels stocks faut-il surveiller ?</button>
                    <button type="button" data-assistant-prompt="Comment les dépenses confirmées se répartissent-elles par catégorie ?">Comment se répartissent les dépenses ?</button>
                </div>
                <div class="assistant-side-note"><strong>À savoir</strong><p>L’assistant ne remplace pas les rapports. Vérifie les montants dans la page Rapports avant toute décision financière.</p></div>
            </aside>
        </section>`;
    renderAssistantConversation();
}

document.addEventListener("input", event => {
    if (!event.target.matches("#assistant-prompt")) return;
    const count = document.querySelector("#assistant-char-count");
    if (count) count.textContent = `${event.target.value.length} / 1 200`;
});

document.addEventListener("keydown", event => {
    if (!event.target.matches("#assistant-prompt") || event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    event.target.form?.requestSubmit();
});

document.addEventListener("click", event => {
    const suggestion = event.target.closest("[data-assistant-prompt]");
    if (suggestion) {
        const input = document.querySelector("#assistant-prompt");
        if (input) {
            input.value = suggestion.dataset.assistantPrompt || "";
            input.focus();
            document.querySelector("#assistant-char-count").textContent = `${input.value.length} / 1 200`;
        }
    }
    if (event.target.closest("#clear-assistant-conversation")) {
        assistantConversation = [];
        renderAssistantConversation();
        setFormStatus("#assistant-status", "Conversation effacée de cet appareil.", "success");
    }
});

document.addEventListener("submit", async event => {
    const form = event.target;
    if (!form.matches("#assistant-form")) return;
    event.preventDefault();
    const input = form.elements.message;
    const prompt = String(input.value || "").trim();
    if (!prompt) return setFormStatus("#assistant-status", "Écris une question avant l’envoi.", "error");

    const release = lockFormSubmission(form);
    if (!release) return;
    input.disabled = true;
    assistantConversation.push({ role: "user", content: prompt });
    assistantConversation = assistantConversation.slice(-10);
    input.value = "";
    document.querySelector("#assistant-char-count").textContent = "0 / 1 200";
    setFormStatus("#assistant-status", "L’assistant prépare une réponse…");
    renderAssistantConversation({ pending: true });

    try {
        if (!window.BingriData?.askBusinessAssistant) {
            throw new Error("Le service de l’assistant IA n’est pas disponible dans cette version.");
        }
        const response = await window.BingriData.askBusinessAssistant(assistantConversation.slice(-8));
        const answer = String(response?.answer || "").trim();
        if (!answer) throw new Error("L’assistant n’a pas retourné de réponse. Réessaie dans un instant.");
        assistantConversation.push({ role: "assistant", content: answer });
        assistantConversation = assistantConversation.slice(-10);
        setFormStatus("#assistant-status", "Réponse reçue.", "success");
    } catch (error) {
        const message = error.message || "L’assistant IA ne peut pas répondre pour le moment.";
        setFormStatus("#assistant-status", message, "error");
        showAppAlert(message, "error");
    } finally {
        input.disabled = false;
        release();
        renderAssistantConversation();
        input.focus();
    }
});

async function exportLegacyLocalData() {
    const statusSelector = "#legacy-backup-status";
    if (!window.indexedDB?.databases) {
        throw new Error("Ce navigateur ne permet pas de détecter l’ancienne base en lecture seule. Les données ne sont pas supprimées; ouvre l’ancienne version de l’application sur cet appareil pour les exporter.");
    }
    const databases = await indexedDB.databases();
    if (!databases.some(item => item.name === "PMEManagerDB")) {
        setFormStatus(statusSelector, "Aucune ancienne base PMEManagerDB n’a été détectée sur cet appareil.", "");
        return;
    }
    const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open("PMEManagerDB");
        request.onupgradeneeded = event => {
            event.target.transaction?.abort();
            reject(new Error("La base détectée a changé pendant l’ouverture. Réessaie sans effacer les données du site."));
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error("Lecture de l’ancienne base impossible."));
    });
    const storeNames = Array.from(db.objectStoreNames);
    const records = await new Promise((resolve, reject) => {
        if (!storeNames.length) return resolve({});
        const tx = db.transaction(storeNames, "readonly");
        const result = {};
        for (const name of storeNames) {
            const request = tx.objectStore(name).getAll();
            request.onsuccess = () => { result[name] = request.result || []; };
            request.onerror = () => reject(request.error || new Error(`Lecture du magasin ${name} impossible.`));
        }
        tx.oncomplete = () => resolve(result);
        tx.onerror = tx.onabort = () => reject(tx.error || new Error("Archive locale interrompue."));
    }).finally(() => db.close());
    const archive = {
        application: "Bingri",
        archive_type: "legacy-local-indexeddb",
        exported_at: new Date().toISOString(),
        source_database: "PMEManagerDB",
        read_only_export: true,
        imported_to_supabase: false,
        stores: records,
    };
    const blob = new Blob([JSON.stringify(archive, null, 2)], { type: "application/json" });
    const link = document.createElement("a");
    const url = URL.createObjectURL(blob);
    link.href = url;
    link.download = `bingri-archive-local-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    const count = Object.values(records).reduce((sum, rows) => sum + rows.length, 0);
    setFormStatus(statusSelector, `Archive créée en lecture seule : ${count} enregistrement(s). La base d’origine n’a pas été modifiée.`, "success");
}

async function renderSettingsPage() {
    companySettings = await getCompanySettings();
    const canManage = activeProfile?.role === "admin";
    pageContent.innerHTML = `
        <section class="welcome-section"><div><span class="eyebrow">ESPACE DE TRAVAIL</span><h1>Paramètres <em>& entreprise.</em></h1>
            <p>Paramètres de l’espace Supabase partagé.</p></div></section>
        <section class="panel settings-panel"><div class="panel-heading"><div><span class="eyebrow">IDENTITÉ COMMERCIALE</span><h2>${canManage ? "Informations de l’entreprise" : "Entreprise"}</h2></div></div>
            <form id="company-settings-form" class="settings-form">
                <label>Nom de l’entreprise<input name="company_name" maxlength="120" required value="${escapeHTML(companySettings.company_name || "Mon entreprise")}" ${canManage ? "" : "readonly"}></label>
                <label>Libellé monétaire<input name="currency_label" maxlength="12" required value="${escapeHTML(companySettings.currency_label || "FCFA")}" ${canManage ? "" : "readonly"}></label>
                ${canManage ? '<button class="primary-button" type="submit">Enregistrer les paramètres</button>' : '<p class="help-text">Seul l’administrateur peut modifier ces paramètres.</p>'}
                <p id="settings-status" class="form-status" role="status" aria-live="polite"></p>
            </form>
        </section>
        <section class="panel legacy-backup-panel"><div class="panel-heading"><div><span class="eyebrow">SAUVEGARDE LOCALE</span><h2>Anciennes données de cet appareil</h2></div></div>
            <p>Les données historiques de l’ancienne base locale restent intactes sur cet appareil et ne sont pas automatiquement copiées dans Supabase. Tu peux télécharger une archive JSON en lecture seule avant toute migration.</p>
            <button type="button" class="secondary-button" id="export-legacy-data">Télécharger l’archive locale</button>
            <p id="legacy-backup-status" class="form-status" role="status" aria-live="polite"></p>
        </section>`;
}

async function renderTeamPage() {
    if (activeProfile?.role !== "admin") throw new Error("Cette page est réservée à l’administrateur.");
    const members = await getAllTeamMembers();
    pageContent.innerHTML = `
        <section class="welcome-section"><div><span class="eyebrow">ADMINISTRATION</span><h1>Comptes <em>& accès.</em></h1>
            <p>Invitez des collaborateurs et gérez leurs rôles ou leur accès.</p></div></section>
        <section class="panel"><div class="panel-heading"><div><span class="eyebrow">ÉQUIPE BINGRI</span><h2>Comptes existants</h2></div><button class="primary-button" id="show-invite-member">＋ Inviter un membre</button></div>
            <div class="table-wrapper"><table><thead><tr><th>Nom</th><th>E-mail</th><th>Rôle</th><th>Accès</th><th>Action</th></tr></thead><tbody>
            ${members.map(member => `<tr data-member-row="${escapeHTML(member.id)}"><td>${escapeHTML(member.full_name || "—")}${member.id === activeUser.id ? " (vous)" : ""}</td><td>${escapeHTML(member.email || "—")}</td>
                <td>${member.role === "admin" ? '<span class="status paid">Administrateur initial</span>' : `<select class="member-role" aria-label="Rôle de ${escapeHTML(member.full_name || member.email)}" ${member.id === activeUser.id ? "disabled" : ""}><option value="employee" ${member.role === "employee" ? "selected" : ""}>Employé</option><option value="responsible" ${member.role === "responsible" ? "selected" : ""}>Responsable</option></select>`}</td>
                <td>${member.role === "admin" ? '<span class="status paid">Protégé</span>' : `<span class="status ${member.is_active ? "paid" : "pending"}">${member.is_active ? "Actif" : member.invited_at ? "Invitation en attente" : "Désactivé"}</span><label class="inline-check"><input class="member-active" type="checkbox" ${member.is_active ? "checked" : ""} ${member.id === activeUser.id ? "disabled" : ""}> Accès actif</label>`}</td>
                <td>${member.role === "admin" ? "Bootstrap initial" : `<button type="button" class="save-member" data-id="${escapeHTML(member.id)}" ${member.id === activeUser.id ? "disabled" : ""}>Enregistrer</button>`}</td></tr>`).join("")}
            </tbody></table></div>
            <p class="help-text">Le compte administrateur initial ne peut pas être rétrogradé ou désactivé depuis Bingri. La promotion d’un autre compte au rôle administrateur n’est pas activée.</p>
        </section>
        <dialog id="invite-member-dialog" class="sale-dialog"><form id="invite-member-form" class="dialog-form">
            <div class="dialog-heading"><div><span class="eyebrow">INVITATION SÉCURISÉE</span><h2>Inviter un membre</h2></div><button type="button" id="close-invite-member" class="close-button" aria-label="Fermer">×</button></div>
            <label>Nom complet<input name="full_name" maxlength="120" required></label>
            <label>Adresse e-mail<input name="email" type="email" maxlength="254" required></label>
            <label>Rôle<select name="role" required><option value="employee">Employé</option><option value="responsible">Responsable</option></select></label>
            <p class="help-text">Un e-mail d’invitation sera envoyé. Le membre choisira son mot de passe à l’ouverture du lien.</p>
            <div class="dialog-actions"><button type="button" id="cancel-invite-member">Annuler</button><button type="submit" class="primary-button">Envoyer l’invitation</button></div>
            <p id="invite-member-status" class="form-status" role="status" aria-live="polite"></p>
        </form></dialog>`;
}

// ==========================================
// 2. NAVIGATION
// ==========================================

const pages = {
    dashboard: { title: "Vue générale", description: "Indicateurs calculés à partir des opérations confirmées par le serveur." },
    products: { title: "Produits & stock", description: "Catalogue partagé et stock validé côté serveur." },
    sales: { title: "Ventes", description: "Historique des ventes confirmées et saisie de nouvelles opérations." },
    clients: { title: "Clients", description: "Répertoire client partagé." },
    credits: { title: "Crédits clients", description: "Suivi des soldes et versements validés." },
    expenses: { title: "Dépenses", description: "Dépenses confirmées et opérations en attente." },
    reports: { title: "Rapports", description: "Les rapports utilisent uniquement les données confirmées." },
    intelligence: { title: "Intelligence", description: "Les analyses avancées restent à construire." },
    settings: { title: "Paramètres", description: "Configuration de l’entreprise." },
    team: { title: "Comptes", description: "Gestion des accès réservée à l’administrateur." }
};

async function showPage(pageName) {
    const page = pages[pageName];
    if (!page || !pageContent) return;
    if (pageName === "team" && activeProfile?.role !== "admin") {
        showAppAlert("La gestion des comptes est réservée à l’administrateur.", "error");
        return;
    }

    const pageChanged = pageName !== currentPage;
    currentPage = pageName;
    document.querySelectorAll(".sidebar .nav-item[data-page]").forEach(button => {
        const isCurrent = button.dataset.page === pageName;
        button.classList.toggle("active", isCurrent);
        if (isCurrent) button.setAttribute("aria-current", "page");
        else button.removeAttribute("aria-current");
    });
    if (breadcrumb) breadcrumb.textContent = page.title;

    try {
        if (pageName === "dashboard") {
            pageContent.innerHTML = originalDashboard;
            await restoreSavedSales();
            await updateDashboardStock();
        } else if (pageName === "products") {
            await renderProductsPage();
        } else if (pageName === "sales") {
            await renderSalesPage();
        } else if (pageName === "clients") {
            await renderClientsPage();
        } else if (pageName === "credits") {
            await renderCreditsPage();
        } else if (pageName === "expenses") {
            await renderExpensesPage();
        } else if (pageName === "reports") {
            await renderReportsPage();
        } else if (pageName === "intelligence") {
            renderIntelligencePage();
        } else if (pageName === "settings") {
            await renderSettingsPage();
        } else if (pageName === "team") {
            await renderTeamPage();
        } else {
            pageContent.innerHTML = `
                <section class="welcome-section"><div><span class="eyebrow">BINGRI / GESTION</span><h1>${page.title}</h1><p>${page.description}</p></div></section>
                <section class="module-placeholder"><span class="eyebrow">À VENIR</span><h2>${page.title}</h2><p>Ce module n’est pas présenté comme opérationnel dans cette version.</p></section>`;
        }
    } catch (error) {
        console.error(`Chargement de la page ${pageName} impossible :`, error);
        showAppAlert(error.message || "Impossible de charger les données de cette page.", "error");
    }

    sidebar?.classList.remove("open");
    menuToggle?.setAttribute("aria-expanded", "false");
    menuToggle?.setAttribute("aria-label", "Ouvrir le menu");

    if (pageChanged) {
        pageContent.classList.remove("is-entering");
        void pageContent.offsetWidth;
        pageContent.classList.add("is-entering");
    }
}

document.addEventListener("click", event => {
    const button = event.target.closest("[data-page]");
    if (button) showPage(button.dataset.page);
});

// ==========================================
// 3. MENU MOBILE
// ==========================================

menuToggle?.addEventListener("click", () => {
    const isOpen = sidebar?.classList.toggle("open") ?? false;
    menuToggle.setAttribute("aria-expanded", String(isOpen));
    menuToggle.setAttribute("aria-label", isOpen ? "Fermer le menu" : "Ouvrir le menu");
});

document.addEventListener("click", event => {
    if (!sidebar || !menuToggle) return;

    const clickedInsideSidebar = sidebar.contains(event.target);
    const clickedMenu = menuToggle.contains(event.target);

    if (!clickedInsideSidebar && !clickedMenu) {
        sidebar.classList.remove("open");
        menuToggle.setAttribute("aria-expanded", "false");
        menuToggle.setAttribute("aria-label", "Ouvrir le menu");
    }
});

// ==========================================
// 4. AFFICHAGE DES VENTES
// ==========================================

function formatAmount(amount) {
    return new Intl.NumberFormat("fr-FR").format(amount);
}

function currencyLabel() {
    return String(companySettings?.currency_label || "FCFA");
}

function formatCurrency(amount) {
    return `${formatAmount(amount)} ${currencyLabel()}`;
}

function updateCurrencyLabels() {
    document.querySelectorAll(".currency-label").forEach(label => {
        label.textContent = currencyLabel();
    });
}

// ==========================================
// CALCUL DES INDICATEURS DU TABLEAU DE BORD
// ==========================================


async function updateDashboardMetrics(sales) {
    const confirmedSales = confirmedRows(sales);
    const totalRevenue = confirmedSales.reduce((total, sale) => total + Number(sale.amount || 0), 0);
    const credits = await getAllCredits();
    const totalCredits = credits.reduce((total, credit) => total + Number(credit.remainingAmount || 0), 0);
    const expenses = confirmedRows(await getAllExpenses());
    const totalExpenses = expenses.reduce((total, expense) => total + Number(expense.amount || 0), 0);
    const commercialBalance = totalRevenue - totalExpenses;
    const revenueElement = document.querySelector("#metric-revenue");
    const salesCountElement = document.querySelector("#metric-sales-count");
    const creditsElement = document.querySelector("#metric-credit-total");
    const expensesElement = document.querySelector("#metric-expenses");
    const balanceElement = document.querySelector("#metric-balance");

    if (revenueElement) revenueElement.innerHTML = `${formatAmount(totalRevenue)} <small class="currency-label">${escapeHTML(currencyLabel())}</small>`;
    if (salesCountElement) salesCountElement.textContent = confirmedSales.length;
    if (creditsElement) creditsElement.innerHTML = `${formatAmount(totalCredits)} <small class="currency-label">${escapeHTML(currencyLabel())}</small>`;
    if (expensesElement) expensesElement.innerHTML = `${formatAmount(totalExpenses)} <small class="currency-label">${escapeHTML(currencyLabel())}</small>`;
    if (balanceElement) balanceElement.innerHTML = `${formatAmount(commercialBalance)} <small class="currency-label">${escapeHTML(currencyLabel())}</small>`;
}

function computeMetrics({ sales, credits, expenses }) {
  const sum = (list, fn) => list.reduce((t, x) => t + Number(fn(x) || 0), 0);

  const confirmedSales = confirmedRows(sales);
  const revenue = sum(confirmedSales, s => s.amount);
  const outstanding = sum(credits.filter(c => c.status !== "paid"), c => c.remainingAmount);
  const cashIn = sum(confirmedSales.filter(s => s.payment !== "Crédit"), s => s.amount)
               + sum(credits, c => c.paidAmount);
  const cashBalance = cashIn - sum(confirmedRows(expenses), e => e.amount);

  return { revenue, outstanding, cashIn, cashBalance };
}


// ==========================================
// MISE À JOUR DU PANNEAU DE STOCK
// ==========================================


async function updateDashboardStock() {
    try {
        const products = await getAllProducts();
        const confirmedProducts = confirmedRows(products);
        const lowStockProducts = confirmedProducts.filter(
            product => Number(product.quantity) <= Number(product.lowStockThreshold ?? 5)
        );
        const productCount = document.querySelector("#stock-product-count");
        const lowCount = document.querySelector("#stock-low-count");
        const alertCount = document.querySelector("#stock-alert-count");
        const stockList = document.querySelector("#dashboard-stock-list");
        if (productCount) productCount.textContent = confirmedProducts.length;
        if (lowCount) lowCount.textContent = lowStockProducts.length;
        if (alertCount) alertCount.textContent = `${lowStockProducts.length} alerte${lowStockProducts.length > 1 ? "s" : ""}`;
        if (!stockList) return;
        stockList.replaceChildren();
        if (lowStockProducts.length === 0) {
            const message = document.createElement("p");
            message.textContent = "Aucun stock faible confirmé.";
            stockList.appendChild(message);
            return;
        }
        lowStockProducts.forEach(product => {
            const item = document.createElement("div");
            item.className = "stock-item";
            const symbol = document.createElement("div");
            symbol.className = "product-symbol";
            symbol.textContent = (product.name || "PR").slice(0, 2).toUpperCase();
            const info = document.createElement("div");
            info.className = "product-info";
            const name = document.createElement("strong");
            name.textContent = product.name || "Produit sans nom";
            const reference = document.createElement("small");
            reference.textContent = `Référence : ${product.reference || "Non renseignée"}`;
            info.append(name, reference);
            const quantity = document.createElement("div");
            quantity.className = "stock-quantity warning";
            quantity.textContent = `${product.quantity} unité${Number(product.quantity) > 1 ? "s" : ""}`;
            item.append(symbol, info, quantity);
            stockList.appendChild(item);
        });
    } catch (error) {
        console.error("Erreur lors du chargement du stock :", error);
    }
}


function createSaleRow(sale, editable = false) {
    const row = document.createElement("tr");

    row.dataset.saleId = sale.id;

    const paymentLabel = sale.payment === "Crédit"
        ? "Crédit"
        : sale.payment === "Espèces"
            ? "Payée"
            : "Mobile Money";

    const values = [
        "Vente",
        sale.client,
        new Date(sale.date).toLocaleDateString("fr-FR"),
        `${formatCurrency(sale.amount)}`
    ];

    values.forEach(value => {
        const cell = document.createElement("td");
        cell.textContent = value;
        row.appendChild(cell);
    });

    const statusCell = document.createElement("td");
    const status = document.createElement("span");

    status.className = sale.syncState === "pending" || sale.payment === "Crédit"
        ? "status pending"
        : "status paid";

    status.textContent = sale.syncState === "pending"
        ? "Modification en attente — non confirmée"
        : paymentLabel;

    statusCell.appendChild(status);
    row.appendChild(statusCell);

    if (editable) {
        const actionCell = document.createElement("td");
        const edit = document.createElement("button");
        edit.type = "button";
        edit.className = "edit-sale";
        edit.dataset.id = sale.id;
        edit.textContent = "Modifier";
        edit.disabled = sale.syncState === "pending";
        if (edit.disabled) edit.title = "Synchronisation en attente";
        actionCell.appendChild(edit);
        row.appendChild(actionCell);
    }
    return row;
}

function getSalesTableBody() {
    return document.querySelector("#page-content tbody");
}

function displaySale(sale) {
    const tableBody = getSalesTableBody();

    if (!tableBody) {
        console.warn("Tableau des ventes introuvable.");
        return;
    }

    // Évite les doublons.
    if (tableBody.querySelector(`[data-sale-id="${sale.id}"]`)) {
        return;
    }

    // Ajoute la vente à la suite, sans inverser le tri.
    tableBody.appendChild(createSaleRow(sale));
}

async function restoreSavedSales() {
    try {
        const sales = await getAllSales();

        const tableBody = getSalesTableBody();

        if (tableBody) {
            const rows = sales.map(sale => createSaleRow(sale));
            tableBody.replaceChildren(...rows);
        }

        await updateDashboardMetrics(sales);

        console.log(`${sales.length} vente(s) restaurée(s).`);

    } catch (error) {
        console.error("Erreur de restauration :", error);
    }
}

function readVerifiedProfileCache() {
    try {
        const value = JSON.parse(localStorage.getItem(PROFILE_CACHE_KEY) || "null");
        const verifiedAt = Date.parse(value?.lastVerifiedAt || "");
        const age = Date.now() - verifiedAt;
        const sessionUserId = supabase?.sessionUserId;
        const isFresh = Number.isFinite(verifiedAt) && age >= 0 && age <= MAX_OFFLINE_PROFILE_AGE_MS;
        if (value?.id && value.is_active === true && isFresh && value.id === sessionUserId) return value;
        localStorage.removeItem(PROFILE_CACHE_KEY);
        return null;
    } catch {
        try { localStorage.removeItem(PROFILE_CACHE_KEY); } catch { /* ignore */ }
        return null;
    }
}

function saveVerifiedProfileCache(profile) {
    try {
        localStorage.setItem(PROFILE_CACHE_KEY, JSON.stringify({
            id: profile.id,
            email: profile.email || "",
            full_name: profile.full_name || "",
            role: profile.role,
            is_active: profile.is_active === true,
            lastVerifiedAt: new Date().toISOString(),
        }));
    } catch { /* Offline access remains available only in this page. */ }
}

function setAuthMode(mode) {
    const loginForm = document.querySelector("#login-form");
    const resetForm = document.querySelector("#reset-form");
    const passwordForm = document.querySelector("#password-form");
    const resetLink = document.querySelector("#show-reset-form");
    const title = document.querySelector("#auth-title");
    const intro = document.querySelector("#auth-intro");
    const passwordTitle = document.querySelector("#password-form-title");
    const passwordIntro = document.querySelector("#password-form-intro");
    const passwordSubmit = document.querySelector("#password-submit");
    const passwordMode = mode === "invite" || mode === "recovery";

    if (loginForm) loginForm.hidden = mode !== "login";
    if (resetForm) resetForm.hidden = mode !== "reset";
    if (passwordForm) passwordForm.hidden = !passwordMode;
    if (resetLink) resetLink.hidden = mode !== "login";
    if (title) {
        title.textContent = mode === "reset"
            ? "Mot de passe oublié ?"
            : mode === "invite"
                ? "Finaliser l’invitation"
                : mode === "recovery"
                    ? "Réinitialiser le mot de passe"
                    : "Connexion à Bingri";
    }
    if (intro) {
        intro.textContent = mode === "reset"
            ? "Saisis ton adresse e-mail pour recevoir un lien de réinitialisation."
            : mode === "invite"
                ? "Choisis un mot de passe pour terminer l’invitation de l’administrateur."
                : mode === "recovery"
                    ? "Choisis un nouveau mot de passe pour ton compte Bingri."
                    : "Connecte-toi avec le compte créé par l’administrateur de ton entreprise.";
    }
    if (passwordTitle) passwordTitle.textContent = mode === "invite" ? "Activer votre compte" : "Choisir un nouveau mot de passe";
    if (passwordIntro) {
        passwordIntro.textContent = mode === "invite"
            ? "Choisissez un mot de passe d’au moins 10 caractères pour terminer l’invitation."
            : "Choisis un mot de passe d’au moins 10 caractères.";
    }
    if (passwordSubmit) passwordSubmit.textContent = mode === "invite" ? "Activer le compte" : "Enregistrer le mot de passe";
}

function showAuthMessage(message, type = "warning") {
    const box = document.querySelector("#config-message");
    if (!box) return;
    box.textContent = message;
    box.className = `auth-message ${type}`;
    box.hidden = false;
}

function updateSessionHeader(online) {
    const displayName = activeProfile?.full_name?.trim() || activeProfile?.email || activeUser?.email || "Compte Bingri";
    const roleLabel = ({ admin: "Administrateur", responsible: "Responsable", employee: "Employé" })[activeProfile?.role] || "Compte";
    const initials = displayName.split(/[\s@._-]+/).filter(Boolean).slice(0, 2).map(part => part[0]).join("").toUpperCase() || "B";
    const name = document.querySelector("#profile-name");
    const role = document.querySelector("#profile-role");
    const avatar = document.querySelector("#profile-avatar");
    const companyName = document.querySelector("#company-name");
    const caption = document.querySelector("#sync-caption");
    const connectionLabel = document.querySelector("#connection-label");
    const badge = document.querySelector("#connection-badge");
    const teamButton = document.querySelector(".admin-only[data-page='team']");
    if (name) name.textContent = displayName;
    if (role) role.textContent = online ? roleLabel : `${roleLabel} · dernier accès vérifié, hors ligne`;
    if (avatar) avatar.textContent = initials;
    if (companyName) companyName.textContent = companySettings.company_name || "Mon entreprise";
    if (caption) caption.textContent = online ? "Données partagées Supabase" : "Cache local · dernière synchronisation";
    if (connectionLabel) connectionLabel.textContent = online ? "Serveur Supabase connecté" : "Hors ligne — saisies en attente";
    if (badge) badge.textContent = online ? "SUPABASE EN LIGNE" : "HORS LIGNE";
    if (teamButton) teamButton.hidden = activeProfile?.role !== "admin" || !online;
    updateCurrencyLabels();
}

async function getProfileForInvitation(user) {
    if (!user?.id) throw new Error("Compte Supabase introuvable.");
    const rows = await supabase.select("profiles", {
        select: "id,email,full_name,role,is_active,invited_by,invited_at",
        id: `eq.${user.id}`,
        limit: "1",
    });
    const profile = rows?.[0];
    if (!profile || !profile.invited_by || !profile.invited_at || !["employee", "responsible"].includes(profile.role)) {
        throw new Error("Aucune invitation Bingri valide n’est associée à ce compte.");
    }
    return profile;
}

async function getActiveProfile(user) {
    if (!user?.id) throw new Error("Compte Supabase introuvable.");
    const rows = await supabase.select("profiles", {
        select: "id,email,full_name,role,is_active",
        id: `eq.${user.id}`,
        limit: "1",
    });
    const profile = rows?.[0];
    if (!profile || profile.is_active !== true) {
        const error = new Error("Ce compte n’est pas actif. Contacte l’administrateur de Bingri.");
        error.code = "profile_inactive";
        throw error;
    }
    return profile;
}

async function activateAuthenticatedUser(user, profile, online, { goDashboard = false } = {}) {
    activeUser = user;
    activeProfile = profile;
    sessionMode = online ? "online" : "offline";
    window.BingriRuntime = { userId: user.id, role: profile.role };
    if (online) saveVerifiedProfileCache(profile);
    document.querySelector("#auth-gate").hidden = true;
    document.querySelector("#app-shell").hidden = false;
    updateSessionHeader(online);

    try {
        companySettings = await getCompanySettings();
    } catch (error) {
        console.warn("Paramètres entreprise non actualisés.", error);
    }
    updateSessionHeader(sessionMode === "online");

    if (sessionMode === "online") {
        try {
            const result = await BingriData.syncOutbox(user.id);
            clearSettledSubmissionIntents(result.settledIds);
            if (result.rejected) showAppAlert(`${result.rejected} opération(s) hors ligne refusée(s) par le serveur. Ouvre la file pour vérifier le motif.`, "error");
            else if (result.confirmed) showAppAlert(`${result.confirmed} opération(s) hors ligne confirmée(s) par le serveur.`, "success");
        } catch (error) {
            console.warn("Synchronisation différée.", error);
            if (error?.code === "network_error" || !navigator.onLine) {
                sessionMode = "offline";
                updateSessionHeader(false);
            }
        }
    }
    await refreshOutboxNotice();
    await showPage(goDashboard ? "dashboard" : currentPage);
}

async function handleOnline() {
    if (!activeUser || !supabase?.hasSession) return;
    try {
        const user = await supabase.currentUser();
        const profile = await getActiveProfile(user);
        activeUser = user;
        activeProfile = profile;
        sessionMode = "online";
        window.BingriRuntime = { userId: user.id, role: profile.role };
        saveVerifiedProfileCache(profile);
        updateSessionHeader(true);
        const result = await BingriData.syncOutbox(user.id);
        clearSettledSubmissionIntents(result.settledIds);
        if (result.rejected) showAppAlert(`${result.rejected} opération(s) hors ligne refusée(s) par le serveur. Ouvre la file.`, "error");
        else if (result.confirmed) showAppAlert(`${result.confirmed} opération(s) hors ligne confirmée(s).`, "success");
        await refreshOutboxNotice();
        await showPage(currentPage);
    } catch (error) {
        if (error?.code === "network_error" || !navigator.onLine) {
            sessionMode = "offline";
            updateSessionHeader(false);
            return;
        }
        await supabase.signOut();
        activeUser = null;
        activeProfile = null;
        sessionMode = "signed-out";
        window.BingriRuntime = null;
        try { localStorage.removeItem(PROFILE_CACHE_KEY); } catch { /* ignore */ }
        document.querySelector("#app-shell").hidden = true;
        document.querySelector("#auth-gate").hidden = false;
        setAuthMode("login");
        showAuthMessage(error.message || "La session a expiré. Reconnecte-toi.", "error");
    }
}

async function handleLogout() {
    const queuedCount = activeUser ? await BingriData.outboxCount(activeUser.id).catch(() => 0) : 0;
    await supabase?.signOut();
    activeUser = null;
    activeProfile = null;
    sessionMode = "signed-out";
    window.BingriRuntime = null;
    try { localStorage.removeItem(PROFILE_CACHE_KEY); } catch { /* ignore */ }
    document.querySelector("#app-shell").hidden = true;
    document.querySelector("#auth-gate").hidden = false;
    setAuthMode("login");
    setFormStatus("#auth-status", queuedCount ? `${queuedCount} opération(s) locale(s) restent associées à ce compte et ne seront pas supprimées à la déconnexion.` : "", "");
    if (!navigator.onLine) showAuthMessage("Déconnexion locale effectuée hors ligne. Les opérations en attente sont conservées sur cet appareil.", "warning");
}

async function initializeApp() {
    const configMessage = document.querySelector("#config-message");
    if (!supabase?.isConfigured) {
        if (configMessage) {
            configMessage.hidden = false;
            configMessage.textContent = "Configuration Supabase publique absente ou invalide. Les variables publiques seront injectées par GitHub Actions; aucune clé secrète ne doit être ajoutée au frontend.";
        }
        return;
    }

    try {
        pendingAuthType = await supabase.captureAuthSessionFromUrl();
    } catch (error) {
        console.warn("Lien d’authentification non reconnu.", error?.code || "callback_failed");
        const message = error?.authType === "recovery"
            ? "Ce lien de réinitialisation est invalide ou expiré. Demande un nouveau lien."
            : error?.authType === "invite"
                ? "Le lien d’invitation est invalide ou expiré. Demande une nouvelle invitation à l’administrateur."
                : "Le lien d’authentification est invalide ou expiré. Demande un nouveau lien ou contacte l’administrateur.";
        showAuthMessage(message, "error");
        return;
    }

    if (pendingAuthType === "invite") {
        try {
            pendingPasswordUser = await supabase.currentUser();
            pendingPasswordProfile = await getProfileForInvitation(pendingPasswordUser);
            setAuthMode("invite");
            setFormStatus("#password-status", "", "");
            return;
        } catch (error) {
            showAuthMessage(error.message || "Lien expiré. Contacte l’administrateur pour une nouvelle invitation.", "error");
            return;
        }
    }

    if (pendingAuthType === "recovery") {
        try {
            pendingPasswordUser = await supabase.currentUser();
            pendingPasswordProfile = await getActiveProfile(pendingPasswordUser);
            setAuthMode("recovery");
            setFormStatus("#password-status", "", "");
            return;
        } catch (error) {
            showAuthMessage(error.message || "Ce lien de réinitialisation est invalide ou expiré. Demande-en un nouveau.", "error");
            return;
        }
    }

    if (!supabase.hasSession) return;
    try {
        const user = await supabase.currentUser();
        const profile = await getActiveProfile(user);
        await activateAuthenticatedUser(user, profile, true, { goDashboard: true });
    } catch (error) {
        if (error?.code === "network_error" || !navigator.onLine) {
            const cached = readVerifiedProfileCache();
            if (cached && supabase.hasSession) {
                const user = { id: cached.id, email: cached.email };
                await activateAuthenticatedUser(user, cached, false, { goDashboard: true });
                showAppAlert("Mode hors ligne : les données affichées proviennent du dernier cache local. Les nouvelles saisies restent non confirmées.", "warning");
                return;
            }
        }
        await supabase.signOut();
        try { localStorage.removeItem(PROFILE_CACHE_KEY); } catch { /* ignore */ }
        if (error?.code !== "profile_inactive") showAuthMessage(error.message || "Session invalide. Reconnecte-toi.", "error");
        else showAuthMessage(error.message, "error");
    }
}

// Authentification par e-mail/mot de passe — aucun compte de démonstration.
document.querySelector("#login-form")?.addEventListener("submit", async event => {
    event.preventDefault();
    if (!supabase?.isConfigured) return showAuthMessage("Supabase n’est pas configuré pour cet environnement.", "warning");
    const form = event.currentTarget;
    const submit = document.querySelector("#login-submit");
    submit.disabled = true;
    setFormStatus("#auth-status", "Connexion en cours…");
    try {
        const email = form.elements.email.value.trim().toLowerCase();
        const user = await supabase.signIn(email, form.elements.password.value);
        const profile = await getActiveProfile(user);
        form.reset();
        setFormStatus("#auth-status", "");
        await activateAuthenticatedUser(user, profile, true, { goDashboard: true });
    } catch (error) {
        if (error?.code === "profile_inactive") await supabase.signOut();
        setFormStatus("#auth-status", error.message || "Connexion impossible.", "error");
    } finally {
        submit.disabled = false;
    }
});

document.querySelector("#show-reset-form")?.addEventListener("click", () => {
    const loginEmail = document.querySelector("#login-email");
    const resetEmail = document.querySelector("#reset-email");
    if (resetEmail) resetEmail.value = loginEmail?.value.trim() || "";
    setFormStatus("#auth-status", "", "");
    setFormStatus("#reset-status", "", "");
    setAuthMode("reset");
    resetEmail?.focus();
});

document.querySelector("#reset-back")?.addEventListener("click", () => {
    setFormStatus("#reset-status", "", "");
    setAuthMode("login");
    document.querySelector("#login-email")?.focus();
});

document.querySelector("#reset-form")?.addEventListener("submit", async event => {
    event.preventDefault();
    if (!supabase?.isConfigured) return showAuthMessage("Supabase n’est pas configuré pour cet environnement.", "warning");
    const form = event.currentTarget;
    const release = lockFormSubmission(form);
    if (!release) return;
    setFormStatus("#reset-status", "Envoi de la demande…");
    try {
        const email = form.elements.email.value.trim().toLowerCase();
        await supabase.requestPasswordReset(email);
        setFormStatus(
            "#reset-status",
            "Si cette adresse correspond à un compte, un lien de réinitialisation sera envoyé.",
            "success",
        );
    } catch (error) {
        console.warn("Demande de réinitialisation refusée.", error?.status || error?.code || "request_failed");
        setFormStatus("#reset-status", "Impossible d’envoyer le lien pour le moment. Réessaie plus tard.", "error");
    } finally {
        release();
    }
});

document.querySelector("#password-form")?.addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const password = form.elements.password.value;
    const confirmPassword = form.elements["password-confirm"].value;
    if (password.length < 10) return setFormStatus("#password-status", "Choisis au moins 10 caractères.", "error");
    if (password !== confirmPassword) return setFormStatus("#password-status", "Les deux mots de passe ne correspondent pas.", "error");
    if (!pendingPasswordUser || !pendingPasswordProfile || !["invite", "recovery"].includes(pendingAuthType)) {
        return setFormStatus("#password-status", "Ce lien n’est plus valide. Demande un nouveau lien.", "error");
    }

    const release = lockFormSubmission(form);
    if (!release) return;
    setFormStatus("#password-status", "Enregistrement du mot de passe…");
    try {
        await supabase.setPassword(password);
        if (pendingAuthType === "invite") await BingriData.acceptInvitation();
        const user = await supabase.currentUser();
        const profile = await getActiveProfile(user);
        form.reset();
        pendingAuthType = null;
        pendingPasswordUser = null;
        pendingPasswordProfile = null;
        await activateAuthenticatedUser(user, profile, true, { goDashboard: true });
    } catch (error) {
        setFormStatus("#password-status", error.message || "Impossible d’enregistrer le mot de passe.", "error");
    } finally {
        release();
    }
});

document.querySelector("#logout-button")?.addEventListener("click", handleLogout);
document.querySelector("#open-outbox")?.addEventListener("click", openOutboxDialog);
document.querySelector("#close-outbox")?.addEventListener("click", () => document.querySelector("#outbox-dialog")?.close());
document.querySelector("#sync-now")?.addEventListener("click", async () => {
    if (!activeUser) return;
    try {
        const result = await BingriData.syncOutbox(activeUser.id);
        clearSettledSubmissionIntents(result.settledIds);
        await refreshOutboxNotice();
        await showPage(currentPage);
        showAppAlert(result.rejected ? `${result.rejected} opération(s) ont été refusées; ouvre leurs détails dans la file.` : `${result.confirmed} opération(s) confirmée(s). ${result.pending} restent en attente.`, result.rejected ? "error" : "success");
        await openOutboxDialog();
    } catch (error) {
        showAppAlert(error.message || "Synchronisation impossible.", "error");
    }
});
document.addEventListener("click", async event => {
    const remove = event.target.closest(".dismiss-outbox-item");
    if (!remove || !activeUser) return;
    await BingriData.removeOutbox(remove.dataset.id, activeUser.id);
    await refreshOutboxNotice();
    await openOutboxDialog();
});

window.addEventListener("offline", () => {
    if (!activeUser) return;
    sessionMode = "offline";
    updateSessionHeader(false);
    refreshOutboxNotice();
    showAppAlert("Connexion perdue. Les prochaines saisies autorisées seront marquées en attente, sans confirmation serveur.", "warning");
});
window.addEventListener("online", handleOnline);

// ==========================================
// 5. SAISIE DES VENTES
// ==========================================

// Le bouton reste fonctionnel même après un changement de page.

document.addEventListener("click", async event => {
    const addButton = event.target.closest("#add-product");
    const closeButton = event.target.closest("#close-product-dialog");
    const cancelButton = event.target.closest("#cancel-product");
    const editButton = event.target.closest(".edit-product");

    const dialog = document.querySelector("#product-dialog");
    const form = document.querySelector("#product-form");

    if (addButton) {
        form.reset();
        delete form.dataset.productId;

        document.querySelector("#product-dialog-title").textContent =
            "Nouveau produit";

        document.querySelector("#save-product").textContent =
            "Enregistrer le produit";

        dialog.showModal();
    }

    if (closeButton || cancelButton) {
        dialog?.close();
    }

    if (editButton) {
        const products = await getAllProducts();
        const product = products.find(
            item => String(item.id) === editButton.dataset.id
        );

        if (!product) {
            alert("Produit introuvable.");
            return;
        }

        form.reset();
        form.dataset.productId = product.id;

        form.elements.name.value = product.name;
        form.elements.reference.value = product.reference;
        form.elements.purchasePrice.value = product.purchasePrice;
        form.elements.sellingPrice.value = product.sellingPrice;
        form.elements.quantity.value = product.quantity;

        document.querySelector("#product-dialog-title").textContent =
            "Modifier le produit";

        document.querySelector("#save-product").textContent =
            "Enregistrer les modifications";

        dialog.showModal();
    }


});


document.addEventListener("submit", async event => {
    if (!event.target.matches("#product-form")) return;

    event.preventDefault();

    const form = event.target;
    const formData = new FormData(form);
    const productId = form.dataset.productId;

    const products = await getAllProducts();

    const existingProduct = products.find(item => String(item.id) === productId);
    if (existingProduct?.syncState === "pending") {
        showAppAlert("Ce produit attend déjà une validation serveur. Synchronise la file avant une nouvelle modification.", "warning");
        return;
    }
    const product = {
        id: productId || crypto.randomUUID(),
        name: formData.get("name").trim(),
        reference: formData.get("reference").trim(),
        purchasePrice: Number(formData.get("purchasePrice")),
        sellingPrice: Number(formData.get("sellingPrice")),
        quantity: Number(formData.get("quantity")),
        lowStockThreshold: existingProduct?.lowStockThreshold ?? 5,
        createdAt: existingProduct?.createdAt || new Date().toISOString(),
        updatedAt: existingProduct?.updatedAt,
    };

    if (
        !product.name ||
        !product.reference ||
        !Number.isFinite(product.purchasePrice) ||
        product.purchasePrice < 0 ||
        !Number.isFinite(product.sellingPrice) ||
        product.sellingPrice <= 0 ||
        !Number.isInteger(product.quantity) ||
        product.quantity < 0
    ) {
        alert("Veuillez vérifier les informations du produit.");
        return;
    }

    const duplicate = products.some(item =>
        item.reference.toLowerCase() === product.reference.toLowerCase() &&
        String(item.id) !== String(product.id)
    );

    if (duplicate) {
        alert("Cette référence existe déjà.");
        return;
    }

    try {
        const result = productId ? await updateProduct(product) : await saveProduct(product);
        document.querySelector("#product-dialog")?.close();
        await renderProductsPage();
        await refreshOutboxNotice();
        showAppAlert(result.status === "pending"
            ? "Produit saisi hors ligne : en attente, non confirmé. Il ne compte pas dans le stock confirmé."
            : productId ? "Produit modifié sur le serveur." : "Produit créé sur le serveur.", result.status === "pending" ? "warning" : "success");
    } catch (error) {
        console.error("Erreur produit :", error);
        showAppAlert(error.message || "Une erreur est survenue.", "error");
    }
});


// Ventes : création et édition transactionnelle avec contrôle de stock serveur.
function setSaleFormMode(editing) {
    if (!saleForm) return;
    const title = saleForm.querySelector("h2");
    const submit = saleForm.querySelector(".submit-sale");
    saleProductSelect.disabled = editing;
    document.querySelector("#sale-payment").disabled = editing;
    if (!editing) {
        delete saleForm.dataset.saleId;
        delete saleForm.dataset.saleUpdatedAt;
        delete saleForm.dataset.saleUnitPrice;
        saleForm.reset();
        if (title) title.textContent = "Nouvelle vente";
        if (submit) submit.textContent = "Enregistrer la vente";
    } else {
        if (title) title.textContent = "Modifier la vente";
        if (submit) submit.textContent = "Enregistrer la modification";
    }
}

saleDialog?.addEventListener("close", () => setSaleFormMode(false));

document.addEventListener("click", async event => {
    const target = event.target;
    const newSaleButton = target.closest("#new-sale");
    const editSaleButton = target.closest(".edit-sale");
    const dialog = document.querySelector("#sale-dialog");
    if (!newSaleButton && !editSaleButton) return;
    if (!dialog) return showAppAlert("Fenêtre de vente introuvable.", "error");

    try {
        setSaleFormMode(false);
        await loadSaleProducts();
        if (newSaleButton) {
            if (!dialog.open) dialog.showModal();
            return;
        }

        const sales = await getAllSales();
        const sale = sales.find(item => String(item.id) === editSaleButton.dataset.id);
        if (!sale) return showAppAlert("Vente introuvable.", "error");
        if (sale.syncState === "pending") return showAppAlert("Cette vente a déjà une modification en attente. Synchronise la file avant une nouvelle modification.", "warning");
        const productOption = Array.from(saleProductSelect.options).find(option => option.value === String(sale.productId));
        if (!productOption) return showAppAlert("Le produit associé à cette vente n’est pas disponible dans le catalogue.", "error");
        productOption.disabled = false;
        saleForm.dataset.saleId = sale.id;
        saleForm.dataset.saleUpdatedAt = sale.updatedAt || "";
        saleForm.dataset.saleUnitPrice = String(sale.unitPrice);
        document.querySelector("#sale-client").value = sale.client || "";
        saleProductSelect.value = sale.productId;
        saleQuantityInput.value = sale.quantity;
        document.querySelector("#sale-payment").value = sale.payment;
        saleUnitPriceInput.value = sale.unitPrice;
        saleAmountInput.value = Number(sale.unitPrice) * Number(sale.quantity);
        setSaleFormMode(true);
        if (!dialog.open) dialog.showModal();
    } catch (error) {
        console.error("Ouverture du formulaire de vente impossible :", error);
        showAppAlert(error.message || "Impossible d’ouvrir le formulaire de vente.", "error");
    }
});

document.querySelector("#close-dialog")?.addEventListener("click", () => saleDialog?.close());

saleForm?.addEventListener("submit", async event => {
    event.preventDefault();
    const release = lockFormSubmission(saleForm);
    if (!release) return;

    try {
        const client = document.querySelector("#sale-client").value.trim();
        const productId = saleProductSelect.value;
        const quantity = Number(saleQuantityInput.value);
        const payment = document.querySelector("#sale-payment").value;
        const product = saleProducts.find(item => String(item.id) === productId);
        if (!client || !product || !Number.isInteger(quantity) || quantity < 1) {
            showAppAlert("Vérifie les informations de la vente.", "error");
            return;
        }
        const matchedClient = saleClients.find(item => item.name.trim().toLocaleLowerCase() === client.toLocaleLowerCase());

        if (saleForm.dataset.saleId) {
            const sales = await getAllSales();
            const original = sales.find(item => String(item.id) === saleForm.dataset.saleId);
            if (!original) return showAppAlert("Vente introuvable.", "error");
            if (original.syncState === "pending") return showAppAlert("La vente a une modification en attente. Synchronise la file avant de recommencer.", "warning");
            const editedSale = {
                ...original,
                client,
                clientId: client === original.client ? (original.clientId || matchedClient?.id || null) : (matchedClient?.id || null),
                quantity,
                amount: Number(original.unitPrice) * quantity,
                updatedAt: saleForm.dataset.saleUpdatedAt,
                pendingBefore: original,
            };
            try {
                const result = await updateSale(editedSale);
                saleDialog.close();
                await refreshOutboxNotice();
                await showPage("sales");
                showAppAlert(result.status === "pending"
                    ? "Modification de vente en attente — non confirmée. Le stock et les rapports ne changent qu’après validation serveur."
                    : "Vente modifiée sur le serveur; stock et crédit ajustés dans la même transaction.", result.status === "pending" ? "warning" : "success");
            } catch (error) {
                showAppAlert(error.message || "Modification de vente impossible.", "error");
            }
            return;
        }

        if (!navigator.onLine && Number(product.quantity) < quantity) {
            showAppAlert("Stock local inférieur à la saisie. La vente reste en attente; le serveur décidera du stock disponible à la reconnexion.", "warning");
        }
        const saleValues = {
            client,
            clientId: matchedClient?.id || null,
            productId: product.id,
            unitPrice: Number(product.sellingPrice),
            quantity,
            payment,
        };
        const intent = await getFormSubmissionIntent("sale-create", saleValues);
        const sale = {
            id: intent.id,
            ...saleValues,
            productName: product.name,
            amount: saleValues.unitPrice * quantity,
            date: intent.occurredAt,
        };
        try {
            const result = await saveSaleWithStock(sale);
            saleDialog.close();
            await refreshOutboxNotice();
            await showPage("dashboard");
            if (result.status === "confirmed") clearFormSubmissionIntent(intent);
            if (result.status === "pending") {
                showAppAlert("Vente saisie hors ligne : en attente, non confirmée. Le stock n’a pas été décrémenté dans les rapports avant validation serveur.", "warning");
            } else {
                showAppAlert("Vente confirmée par le serveur. Le stock a été mis à jour.", "success");
            }
        } catch (error) {
            console.error("Erreur de vente :", error);
            showAppAlert(error.message || "Impossible d’enregistrer la vente.", "error");
        }
    } catch (error) {
        console.error("Erreur de préparation de vente :", error);
        showAppAlert(error.message || "Impossible de préparer la vente.", "error");
    } finally {
        release();
    }
});

// ==========================================
// 7. INITIALISATION
// ==========================================

document.addEventListener("DOMContentLoaded", initializeApp);

// ==========================================
// FORMULAIRES COMMERCIAUX ET ADMINISTRATION
// ==========================================

document.addEventListener("click", async event => {
    const target = event.target;
    const addExpense = target.closest("#add-expense");
    const closeExpense = target.closest("#close-expense-dialog, #cancel-expense");
    const editExpense = target.closest(".edit-expense");
    if (addExpense) createExpenseDialog().showModal();
    if (closeExpense) document.querySelector("#expense-dialog")?.close();
    if (editExpense) {
        try {
            const expenses = await getAllExpenses();
            const expense = expenses.find(item => String(item.id) === editExpense.dataset.id);
            if (!expense) return showAppAlert("Dépense introuvable.", "error");
            if (expense.syncState === "pending") return showAppAlert("Cette dépense attend déjà une validation serveur.", "warning");
            const dialog = createExpenseDialog();
            const form = dialog.querySelector("#expense-form");
            const date = expense.date ? new Date(expense.date).toISOString().slice(0, 10) : "";
            form.elements.description.value = expense.description || "";
            form.elements.category.value = expense.category || "";
            form.elements.amount.value = expense.amount ?? "";
            form.elements.date.value = date;
            form.dataset.expenseId = expense.id;
            form.querySelector("h2").textContent = "Modifier la dépense";
            form.querySelector('button[type="submit"]').textContent = "Enregistrer la modification";
            dialog.showModal();
        } catch (error) {
            showAppAlert(error.message || "Impossible d’ouvrir cette dépense.", "error");
        }
    }

    const addClient = target.closest("#add-client");
    const closeClient = target.closest("#close-client-dialog, #cancel-client");
    const editClient = target.closest(".edit-client");
    if (addClient) {
        const dialog = document.querySelector("#client-dialog");
        const form = document.querySelector("#client-form");
        form?.reset();
        if (form) delete form.dataset.clientId;
        document.querySelector("#client-dialog-title").textContent = "Nouveau client";
        dialog?.showModal();
    }
    if (closeClient) document.querySelector("#client-dialog")?.close();
    if (editClient) {
        const clients = await getAllClients();
        const client = clients.find(item => String(item.id) === editClient.dataset.id);
        if (!client) return showAppAlert("Client introuvable.", "error");
        if (client.syncState === "pending") return showAppAlert("Cette fiche client est déjà en attente de validation.", "warning");
        const dialog = document.querySelector("#client-dialog");
        const form = document.querySelector("#client-form");
        form.elements.name.value = client.name || "";
        form.elements.phone.value = client.phone || "";
        form.elements.email.value = client.email || "";
        form.elements.notes.value = client.notes || "";
        form.dataset.clientId = client.id;
        document.querySelector("#client-dialog-title").textContent = "Modifier le client";
        dialog?.showModal();
    }

    const openInvite = target.closest("#show-invite-member");
    const closeInvite = target.closest("#close-invite-member, #cancel-invite-member");
    const saveMember = target.closest(".save-member");
    const exportLegacy = target.closest("#export-legacy-data");
    if (exportLegacy) {
        exportLegacy.disabled = true;
        setFormStatus("#legacy-backup-status", "Recherche de l’ancienne base locale…");
        try { await exportLegacyLocalData(); }
        catch (error) { setFormStatus("#legacy-backup-status", error.message || "Export local impossible.", "error"); }
        finally { exportLegacy.disabled = false; }
    }
    if (openInvite) document.querySelector("#invite-member-dialog")?.showModal();
    if (closeInvite) document.querySelector("#invite-member-dialog")?.close();
    if (saveMember) {
        const row = document.querySelector(`[data-member-row="${CSS.escape(saveMember.dataset.id)}"]`);
        const role = row?.querySelector(".member-role")?.value;
        const isActive = row?.querySelector(".member-active")?.checked;
        if (!row || !role || typeof isActive !== "boolean") return;
        saveMember.disabled = true;
        try {
            await updateMember(saveMember.dataset.id, role, isActive);
            await renderTeamPage();
            showAppAlert("Compte mis à jour par le serveur.", "success");
        } catch (error) {
            showAppAlert(error.message || "Modification du compte impossible.", "error");
            saveMember.disabled = false;
        }
    }
});

document.addEventListener("submit", async event => {
    const form = event.target;
    if (form.matches("#expense-form")) {
        event.preventDefault();
        const release = lockFormSubmission(form);
        if (!release) return;
        try {
            const formData = new FormData(form);
            const expenseId = form.dataset.expenseId;
            const existing = expenseId ? (await getAllExpenses()).find(item => String(item.id) === expenseId) : null;
            if (existing?.syncState === "pending") return showAppAlert("Cette dépense attend déjà une validation serveur.", "warning");
            const dateValue = formData.get("date");
            const values = {
                description: String(formData.get("description") || "").trim(),
                category: String(formData.get("category") || "").trim(),
                amount: Number(formData.get("amount")),
                date: dateValue ? new Date(`${dateValue}T12:00:00`).toISOString() : "",
            };
            if (!values.description || !values.category || !Number.isFinite(values.amount) || values.amount <= 0 || !dateValue) {
                return showAppAlert("Vérifie les informations de la dépense.", "error");
            }
            const intent = expenseId ? null : await getFormSubmissionIntent("expense-create", values);
            const expense = {
                id: expenseId || intent.id,
                ...values,
                createdAt: existing?.createdAt || new Date().toISOString(),
                updatedAt: existing?.updatedAt,
            };
            try {
                const result = expenseId ? await updateExpense(expense) : await saveExpense(expense);
                document.querySelector("#expense-dialog")?.close();
                await renderExpensesPage();
                await refreshOutboxNotice();
                if (intent && result.status === "confirmed") clearFormSubmissionIntent(intent);
                showAppAlert(result.status === "pending"
                    ? expenseId
                        ? "Modification de dépense en attente — non confirmée. Les totaux restent inchangés jusqu’à la validation du serveur."
                        : "Dépense saisie hors ligne : en attente, non confirmée. Elle n’est pas incluse dans les totaux avant validation serveur."
                    : expenseId ? "Dépense modifiée sur le serveur." : "Dépense enregistrée sur le serveur.", result.status === "pending" ? "warning" : "success");
            } catch (error) {
                console.error("Erreur dépense :", error);
                showAppAlert(error.message || "Impossible d’enregistrer la dépense.", "error");
            }
        } catch (error) {
            console.error("Préparation de la dépense impossible :", error);
            showAppAlert(error.message || "Impossible de préparer la dépense.", "error");
        } finally {
            release();
        }
        return;
    }

    if (form.matches("#client-form")) {
        event.preventDefault();
        const formData = new FormData(form);
        const clientId = form.dataset.clientId;
        const existing = clientId ? (await getAllClients()).find(item => String(item.id) === clientId) : null;
        if (existing?.syncState === "pending") return showAppAlert("Cette fiche client attend déjà une validation serveur.", "warning");
        const client = {
            id: clientId || crypto.randomUUID(),
            name: String(formData.get("name") || "").trim(),
            phone: String(formData.get("phone") || "").trim(),
            email: String(formData.get("email") || "").trim().toLowerCase(),
            notes: String(formData.get("notes") || "").trim(),
            createdAt: existing?.createdAt || new Date().toISOString(),
            updatedAt: existing?.updatedAt,
        };
        if (!client.name) return showAppAlert("Le nom du client est obligatoire.", "error");
        try {
            const result = clientId ? await updateClient(client) : await saveClient(client);
            document.querySelector("#client-dialog")?.close();
            await renderClientsPage();
            await refreshOutboxNotice();
            showAppAlert(result.status === "pending"
                ? clientId ? "Modification du client en attente — non confirmée par le serveur." : "Client saisi hors ligne : en attente, non confirmé."
                : clientId ? "Fiche client modifiée sur le serveur." : "Fiche client créée sur le serveur.", result.status === "pending" ? "warning" : "success");
        } catch (error) {
            showAppAlert(error.message || "Impossible d’enregistrer ce client.", "error");
        }
        return;
    }

    if (form.matches("#company-settings-form")) {
        event.preventDefault();
        if (activeProfile?.role !== "admin") return showAppAlert("Seul l’administrateur peut modifier les paramètres d’entreprise.", "error");
        const data = new FormData(form);
        const name = String(data.get("company_name") || "").trim();
        const currency = String(data.get("currency_label") || "").trim();
        if (!name || name.length > 120 || !currency || currency.length > 12) return setFormStatus("#settings-status", "Vérifie le nom et le libellé monétaire.", "error");
        const submit = form.querySelector('button[type="submit"]');
        submit.disabled = true;
        setFormStatus("#settings-status", "Enregistrement sur Supabase…");
        try {
            await updateCompanySettings(name, currency);
            companySettings = await getCompanySettings();
            updateSessionHeader(sessionMode === "online");
            setFormStatus("#settings-status", "Paramètres enregistrés sur le serveur.", "success");
            showAppAlert("Paramètres de l’entreprise enregistrés sur le serveur.", "success");
        } catch (error) {
            const message = error.message || "Enregistrement impossible.";
            setFormStatus("#settings-status", message, "error");
            showAppAlert(message, "error");
        } finally { submit.disabled = false; }
        return;
    }

    if (form.matches("#invite-member-form")) {
        event.preventDefault();
        if (activeProfile?.role !== "admin" || sessionMode !== "online") return setFormStatus("#invite-member-status", "Une connexion serveur et le rôle administrateur sont requis.", "error");
        const data = new FormData(form);
        const fullName = String(data.get("full_name") || "").trim();
        const email = String(data.get("email") || "").trim().toLowerCase();
        const role = String(data.get("role") || "employee");
        const submit = form.querySelector('button[type="submit"]');
        submit.disabled = true;
        setFormStatus("#invite-member-status", "Envoi de l’invitation…");
        try {
            await inviteMember(email, fullName, role);
            form.reset();
            document.querySelector("#invite-member-dialog")?.close();
            await renderTeamPage();
            showAppAlert(`Invitation envoyée à ${email}. Le compte sera actif après son acceptation.`, "success");
        } catch (error) {
            setFormStatus("#invite-member-status", error.message || "Invitation impossible.", "error");
        } finally { submit.disabled = false; }
    }
});

if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
        navigator.serviceWorker
            .register("./service-worker.js")
            .then(() => {
                console.log("Bingri : Service Worker activé.");
            })
            .catch(error => {
                console.error("Erreur Service Worker :", error);
            });
    });
}

// Empêche le navigateur d'effacer les données IndexedDB
if (navigator.storage?.persist) {
    navigator.storage.persist().catch(error => {
        console.warn("La persistance locale n’a pas été accordée.", error);
    });
}