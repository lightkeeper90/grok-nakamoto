// One interface over today's Bitcoin signature (Schnorr) and the post-quantum candidates.
import { schnorr } from '@noble/curves/secp256k1.js';
import { ml_dsa44, ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { slh_dsa_sha2_128s, slh_dsa_sha2_128f } from '@noble/post-quantum/slh-dsa.js';
import { falcon512 } from '@noble/post-quantum/falcon.js';

const pqScheme = (impl) => ({
  keygen: () => impl.keygen(),
  sign: (msg, sk) => impl.sign(msg, sk),
  verify: (sig, msg, pk) => impl.verify(sig, msg, pk),
});

export const SCHEMES = {
  schnorr: {
    name: 'Schnorr secp256k1', family: "Today's Bitcoin signature", quantumSafe: false, iterations: 20,
    keygen: () => { const secretKey = schnorr.utils.randomSecretKey(); return { secretKey, publicKey: schnorr.getPublicKey(secretKey) }; },
    sign: (msg, sk) => schnorr.sign(msg, sk),
    verify: (sig, msg, pk) => schnorr.verify(sig, msg, pk),
  },
  'ml-dsa-44': { name: 'ML-DSA-44', family: 'Lattice (FIPS 204)', quantumSafe: true, iterations: 8, ...pqScheme(ml_dsa44) },
  'ml-dsa-65': { name: 'ML-DSA-65', family: 'Lattice (FIPS 204)', quantumSafe: true, iterations: 6, ...pqScheme(ml_dsa65) },
  'falcon-512': { name: 'Falcon-512', family: 'Lattice (FN-DSA draft)', quantumSafe: true, iterations: 5, ...pqScheme(falcon512) },
  'slh-dsa-128f': { name: 'SLH-DSA-SHA2-128f', family: 'Hash-based (FIPS 205)', quantumSafe: true, iterations: 2, ...pqScheme(slh_dsa_sha2_128f) },
  'slh-dsa-128s': { name: 'SLH-DSA-SHA2-128s', family: 'Hash-based (FIPS 205)', quantumSafe: true, iterations: 1, ...pqScheme(slh_dsa_sha2_128s) },
};
export const SCHEME_IDS = Object.keys(SCHEMES);
