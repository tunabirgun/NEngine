# SPDX-License-Identifier: GPL-3.0-or-later
def register():
    from . import job, ui
    from .checks import missing, motion
    from .ui import activities, output, perform
    job.register()
    motion.register()
    ui.register()
    perform.register()
    activities.register()
    output.register()
    missing.register()


def unregister():
    from . import job, ui
    from .checks import missing, motion
    from .ui import activities, output, perform
    missing.unregister()
    output.unregister()
    activities.unregister()
    perform.unregister()
    ui.unregister()
    motion.unregister()
    job.unregister()
