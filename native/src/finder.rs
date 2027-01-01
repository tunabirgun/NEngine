//! Receive Finder document events without replacing winit's application delegate.
use eframe::egui::Context;
use objc2::{DefinedClass, MainThreadOnly, define_class, msg_send, rc::Retained, sel};
use objc2_app_kit::NSApplicationWillFinishLaunchingNotification;
use objc2_core_services::{kAEOpenDocuments, kCoreEventClass, keyDirectObject};
use objc2_foundation::{
    MainThreadMarker, NSAppleEventDescriptor as Descriptor, NSAppleEventManager, NSNotification,
    NSNotificationCenter, NSObject,
};
use std::{path::PathBuf, sync::mpsc::SyncSender};

struct Delivery {
    send: SyncSender<PathBuf>,
    ctx: Context,
}

fn documents(event: &Descriptor) -> Vec<PathBuf> {
    let Some(items) = event.paramDescriptorForKeyword(keyDirectObject) else {
        return Vec::new();
    };
    // Apple Event list indices start at one. Accept only the two native file types.
    (1..=items.numberOfItems().min(crate::DOCUMENT_LIMIT as isize))
        .filter_map(|i| {
            let url = items.descriptorAtIndex(i)?.fileURLValue()?;
            if !url.isFileURL()
                || url.host().is_some_and(|host| {
                    let host = host.to_string();
                    !host.is_empty() && !host.eq_ignore_ascii_case("localhost")
                })
            {
                return None;
            }
            let path = url.to_file_path()?;
            (path.is_absolute()
                && matches!(
                    crate::files::extension(&path).as_str(),
                    "noetic" | "noeticcut"
                ))
            .then_some(path)
        })
        .collect()
}

define_class!(
    // SAFETY: NSObject has no subclassing requirements. AppKit delivers the
    // launch notification and open-document events on its main thread.
    #[unsafe(super = NSObject)]
    #[thread_kind = MainThreadOnly]
    #[ivars = Delivery]
    struct NoeticDocumentHandler;

    impl NoeticDocumentHandler {
        #[unsafe(method(installDocumentHandler:))]
        fn install(&self, _notification: &NSNotification) {
            // SAFETY: The selector below accepts the two descriptors required
            // by NSAppleEventManager, returns void and leaves the reply alone.
            unsafe {
                NSAppleEventManager::sharedAppleEventManager().setEventHandler_andSelector_forEventClass_andEventID(
                    self, sel!(receiveDocuments:reply:), kCoreEventClass, kAEOpenDocuments,
                );
            }
        }

        #[unsafe(method(receiveDocuments:reply:))]
        fn receive(&self, event: &Descriptor, _reply: &Descriptor) {
            for path in documents(event) {
                if self.ivars().send.try_send(path).is_err() {
                    break;
                }
            }
            self.ivars().ctx.request_repaint();
        }
    }
);

pub struct Registration(Retained<NoeticDocumentHandler>);

impl Registration {
    pub fn new(send: SyncSender<PathBuf>, ctx: Context) -> Result<Self, String> {
        let mtm = MainThreadMarker::new().ok_or("Start the editor on the main thread")?;
        let handler = NoeticDocumentHandler::alloc(mtm).set_ivars(Delivery { send, ctx });
        // SAFETY: NSObject's designated initializer has no additional arguments.
        let handler: Retained<NoeticDocumentHandler> = unsafe { msg_send![super(handler), init] };
        // SAFETY: The observer lives until the event loop exits. Its selector
        // accepts one NSNotification and has no return value.
        unsafe {
            NSNotificationCenter::defaultCenter().addObserver_selector_name_object(
                &handler,
                sel!(installDocumentHandler:),
                Some(NSApplicationWillFinishLaunchingNotification),
                None,
            );
        }
        Ok(Self(handler))
    }
}

impl Drop for Registration {
    fn drop(&mut self) {
        // SAFETY: The retained observer is the same object registered in new.
        unsafe {
            NSNotificationCenter::defaultCenter().removeObserver(&self.0);
        }
        NSAppleEventManager::sharedAppleEventManager()
            .removeEventHandlerForEventClass_andEventID(kCoreEventClass, kAEOpenDocuments);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use objc2_foundation::NSURL;

    #[test]
    fn finder_keeps_unicode_paths_and_skips_other_file_types() {
        let event =
            Descriptor::appleEventWithEventClass_eventID_targetDescriptor_returnID_transactionID(
                kCoreEventClass,
                kAEOpenDocuments,
                None,
                -1,
                0,
            );
        assert!(documents(&event).is_empty());
        let list = Descriptor::listDescriptor();
        let dir = tempfile::tempdir().unwrap();
        let paths =
            ["Çay #1.noetic", "untitled.obj", "Assembly.NOETICCUT"].map(|p| dir.path().join(p));
        for (i, p) in paths.iter().enumerate() {
            std::fs::write(p, [i as u8]).unwrap();
            let url = NSURL::from_file_path(p).unwrap();
            list.insertDescriptor_atIndex(&Descriptor::descriptorWithFileURL(&url), i as isize + 1);
        }
        event.setParamDescriptor_forKeyword(&list, keyDirectObject);
        // File-system URLs may decompose accented names. Check the files the
        // received paths resolve to, including their order.
        let result = documents(&event);
        assert_eq!(result.len(), 2);
        assert_eq!(std::fs::read(&result[0]).unwrap(), [0]);
        assert_eq!(std::fs::read(&result[1]).unwrap(), [2]);
    }
}
