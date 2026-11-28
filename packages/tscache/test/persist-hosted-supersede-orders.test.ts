import { orderTests } from "./persist-orders";

// Step 150 C19 extends the hosted event orders with supersede.
orderTests(true, { supersede: true });
