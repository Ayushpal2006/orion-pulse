// Signature check against Cloudinary's documented example (docs: "Generating authentication signatures").
import assert from "assert";
import { signCloudinaryParams } from "../utils/cloudinary-upload";
assert.strictEqual(
  signCloudinaryParams({ timestamp: 1315060510, public_id: "sample_image" }, "abcd"),
  "b4ad47fb4e25c7bf5f92a20089f9db59bc302313"
);
console.log("PASS cloudinary signature");
