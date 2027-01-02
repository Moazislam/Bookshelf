//! Windows Firewall keeps block rules for an app when someone dismisses its
//! prompt, and a block rule beats any allow rule. Reading rules needs no admin
//! rights. To change them, Windows opens its own firewall settings object with
//! admin rights, so no BookShelf code ever runs elevated.
use std::path::Path;

use windows::Win32::Foundation::{ERROR_CANCELLED, VARIANT_TRUE};
use windows::Win32::NetworkManagement::WindowsFirewall::{
    INetFwPolicy2, INetFwRule, NET_FW_ACTION_ALLOW, NET_FW_ACTION_BLOCK, NET_FW_RULE_DIR_IN, NetFwPolicy2,
};
use windows::Win32::System::Com::{
    BIND_OPTS, BIND_OPTS3, CLSCTX_INPROC_SERVER, CLSCTX_LOCAL_SERVER, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoCreateInstance,
    CoGetObject, CoInitializeEx, CoUninitialize, IDispatch,
};
use windows::Win32::System::Ole::IEnumVARIANT;
use windows::Win32::System::Variant::VARIANT;
use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
use windows::core::{BSTR, Interface, Result, w};

use crate::error::{AppError, AppResult};

struct Com;

impl Com {
    fn start() -> Result<Self> {
        unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) }.ok()?;
        Ok(Self)
    }
}

impl Drop for Com {
    fn drop(&mut self) {
        unsafe { CoUninitialize() }
    }
}

fn policy() -> Result<INetFwPolicy2> {
    unsafe { CoCreateInstance(&NetFwPolicy2, None, CLSCTX_INPROC_SERVER) }
}

/// The same Windows object, after one admin prompt shown by Windows itself.
fn elevated_policy() -> Result<INetFwPolicy2> {
    unsafe {
        let mut options = BIND_OPTS3 { hwnd: GetForegroundWindow(), ..Default::default() };
        options.Base.Base.cbStruct = size_of::<BIND_OPTS3>() as u32;
        options.Base.dwClassContext = CLSCTX_LOCAL_SERVER.0;
        // HNetCfg.FwPolicy2
        CoGetObject(w!("Elevation:Administrator!new:{E2B3C97F-6AE1-41AC-817A-F6F92166D7DD}"), Some(&raw const options as *const BIND_OPTS))
    }
}

/// Active inbound block rules for `exe` on a network this PC is using now.
fn blocking_rules(policy: &INetFwPolicy2, exe: &Path) -> Result<Vec<INetFwRule>> {
    let mut blocking = Vec::new();
    unsafe {
        let active = policy.CurrentProfileTypes()?;
        let rules: IEnumVARIANT = policy.Rules()?._NewEnum()?.cast()?;
        loop {
            let mut item = [VARIANT::default()];
            let mut fetched = 0;
            if rules.Next(&mut item, &mut fetched).is_err() || fetched == 0 {
                return Ok(blocking);
            }
            let Ok(rule) = IDispatch::try_from(&item[0]).and_then(|d| d.cast::<INetFwRule>()) else { continue };
            if rule.Action()? == NET_FW_ACTION_BLOCK
                && rule.Direction()? == NET_FW_RULE_DIR_IN
                && rule.Enabled()? == VARIANT_TRUE
                && rule.Profiles()? & active != 0
                && same_program(&rule.ApplicationName()?.to_string(), exe)
            {
                blocking.push(rule);
            }
        }
    }
}

fn same_program(rule: &str, exe: &Path) -> bool {
    !rule.is_empty() && rule.to_lowercase() == exe.to_string_lossy().trim_start_matches(r"\\?\").to_lowercase()
}

/// Turns a block into an allow for the local subnet. The program, protocol and
/// networks stay as they were, and the address limit comes first so the rule is
/// never wider than that.
fn allow_local(rule: &INetFwRule) -> Result<()> {
    unsafe {
        rule.SetRemoteAddresses(&BSTR::from("LocalSubnet"))?;
        rule.SetAction(NET_FW_ACTION_ALLOW)
    }
}

/// False when unsure: a wrong "Windows is blocking BookShelf" would mislead.
pub(crate) fn blocked() -> bool {
    let check = || -> Result<bool> {
        let exe = std::env::current_exe()?;
        let _com = Com::start()?;
        Ok(!blocking_rules(&policy()?, &exe)?.is_empty())
    };
    check().unwrap_or(false)
}

/// Shows one Windows admin prompt, then lifts the block on this program.
pub(crate) fn allow() -> AppResult<()> {
    let change = || -> Result<()> {
        let exe = std::env::current_exe()?;
        let _com = Com::start()?;
        for rule in blocking_rules(&elevated_policy()?, &exe)? {
            allow_local(&rule)?;
        }
        Ok(())
    };
    let message = match change() {
        Ok(()) if !blocked() => return Ok(()),
        Err(e) if e.code() == ERROR_CANCELLED.to_hresult() => "Windows still blocks BookShelf. Choose Fix it again and then Yes.",
        _ => "Windows could not change the firewall. Allow BookShelf in Windows Security > Firewall & network protection.",
    };
    Err(AppError::Other(message.into()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::NetworkManagement::WindowsFirewall::NetFwRule;

    #[test]
    fn reads_rules_without_admin_rights() {
        let _com = Com::start().unwrap();
        let none = blocking_rules(&policy().unwrap(), Path::new(r"C:\nowhere\bookshelf.exe")).unwrap();
        assert!(none.is_empty());
    }

    #[test]
    fn matches_only_this_program() {
        let exe = Path::new(r"\\?\C:\Users\Me\BookShelf\bookshelf.exe");
        assert!(same_program(r"C:\users\me\bookshelf\bookshelf.exe", exe));
        assert!(!same_program(r"C:\users\me\other\bookshelf.exe", exe));
        assert!(!same_program("", exe));
    }

    #[test]
    fn a_lifted_block_allows_only_this_program_from_the_local_subnet() {
        let _com = Com::start().unwrap();
        // Only in memory: nothing is added to this PC's firewall.
        unsafe {
            let rule: INetFwRule = CoCreateInstance(&NetFwRule, None, CLSCTX_INPROC_SERVER).unwrap();
            rule.SetApplicationName(&BSTR::from(r"C:\a b\bookshelf.exe")).unwrap();
            rule.SetProtocol(6).unwrap();
            rule.SetProfiles(2).unwrap();
            rule.SetAction(NET_FW_ACTION_BLOCK).unwrap();
            allow_local(&rule).unwrap();
            assert_eq!(rule.Action().unwrap(), NET_FW_ACTION_ALLOW);
            assert_eq!(rule.RemoteAddresses().unwrap().to_string(), "LocalSubnet");
            assert_eq!(rule.ApplicationName().unwrap().to_string(), r"C:\a b\bookshelf.exe");
            assert_eq!((rule.Protocol().unwrap(), rule.Profiles().unwrap()), (6, 2));
        }
    }
}
