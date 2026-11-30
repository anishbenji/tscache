import { orderTests } from "./persist-orders";

// Step 150 C19 extends the persister's event orders with supersede.
orderTests(false, { supersede: true });
