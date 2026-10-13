import { UNIT_ENV } from "./env";
import { resetStores } from "./db";

export default async function setup() {
  await resetStores(UNIT_ENV);
}
