// Prints a fresh licence key pair. Keep the private half on the server only.
import { generateLicenceKeys } from "@workbench/licence";

const { privateKey, publicKey } = generateLicenceKeys();
const oneLine = (pem: string) => pem.trim().replace(/\n/g, "\\n");
console.log("# server: WB_LICENCE_PRIVATE_KEY");
console.log(oneLine(privateKey));
console.log("\n# app build (release workflow variable): WB_LICENCE_PUBLIC_KEY");
console.log(oneLine(publicKey));
