//! Decoder for the fixed Passport 402 message layout (big-endian, packed).
//!
//! ```text
//! [0]      u8        version = 1
//! [1..33]  [u8;32]   invoice_id
//! [33]     u8        seller_len (1..=64)
//! [34..]   bytes     seller (UTF-8 StrKey G... or C...)
//! [+0..8]  u64 BE    amount6 (USDC 6 decimals)
//! [+8..28] [u8;20]   payer (EVM address)
//! ```
//!
//! Total length = 62 + seller_len. Any other length is rejected.

use crate::errors::Error;
use soroban_sdk::{Address, Bytes, BytesN, Env, String};

pub const MESSAGE_VERSION: u8 = 1;
pub const MAX_SELLER_LEN: u32 = 64;
/// version (1) + invoice_id (32) + seller_len (1).
pub const PREFIX_LEN: u32 = 34;
/// amount6 (8) + payer (20).
pub const SUFFIX_LEN: u32 = 28;
/// Total length without the seller bytes.
pub const BASE_LEN: u32 = PREFIX_LEN + SUFFIX_LEN;

/// Decoded message with a validated Stellar seller address.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DecodedMessage {
    pub invoice_id: BytesN<32>,
    pub seller: Address,
    pub amount6: u64,
    pub payer: BytesN<20>,
}

/// Decode one message. Returns a typed error for any bad field.
pub fn decode(env: &Env, message: &Bytes) -> Result<DecodedMessage, Error> {
    let len = message.len();
    if len < PREFIX_LEN {
        return Err(Error::InvalidLength);
    }

    if message.get_unchecked(0) != MESSAGE_VERSION {
        return Err(Error::InvalidVersion);
    }

    let seller_len = message.get_unchecked(33);
    if seller_len == 0 || seller_len > MAX_SELLER_LEN as u8 {
        return Err(Error::InvalidSellerLength);
    }

    let expected_len = BASE_LEN + seller_len as u32;
    if len != expected_len {
        return Err(Error::InvalidLength);
    }

    let mut invoice_bytes = [0u8; 32];
    for i in 0..32u32 {
        invoice_bytes[i as usize] = message.get_unchecked(1 + i);
    }
    let invoice_id = BytesN::from_array(env, &invoice_bytes);

    let mut seller_bytes = [0u8; 64];
    for i in 0..seller_len as u32 {
        seller_bytes[i as usize] = message.get_unchecked(PREFIX_LEN + i);
    }
    let seller_slice = &seller_bytes[..seller_len as usize];

    // Only account (G...) and contract (C...) StrKeys are valid sellers.
    match stellar_strkey::Strkey::from_slice(seller_slice) {
        Ok(stellar_strkey::Strkey::PublicKeyEd25519(_))
        | Ok(stellar_strkey::Strkey::Contract(_)) => {}
        _ => return Err(Error::InvalidSeller),
    }
    let seller = Address::from_string(&String::from_bytes(env, seller_slice));

    let mut offset = PREFIX_LEN + seller_len as u32;
    let mut amount6: u64 = 0;
    for _ in 0..8u32 {
        amount6 = (amount6 << 8) | message.get_unchecked(offset) as u64;
        offset += 1;
    }

    let mut payer_bytes = [0u8; 20];
    for i in 0..20u32 {
        payer_bytes[i as usize] = message.get_unchecked(offset + i);
    }
    let payer = BytesN::from_array(env, &payer_bytes);

    Ok(DecodedMessage {
        invoice_id,
        seller,
        amount6,
        payer,
    })
}
