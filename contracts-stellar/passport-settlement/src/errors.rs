use common_macros::contract_error;

/// Contract errors. Discriminants are stable and shared with off-chain readers.
#[contract_error]
pub enum Error {
    Paused = 1,
    AlreadyPaid = 2,
    InvalidAmount = 3,
    InvalidSeller = 4,
    InsufficientVault = 5,
    MathOverflow = 6,
    NotOwner = 7,
    InvalidConfig = 8,
    InvalidVersion = 9,
    InvalidLength = 10,
    InvalidSellerLength = 11,
}
