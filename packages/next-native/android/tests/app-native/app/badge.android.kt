package fixture.app

import android.content.Context
import android.view.View
import dev.nextnative.modules.NNProps
import dev.nextnative.modules.NNViewComponent

class Badge(context: Context, val props: NNProps) : View(context, null), NNViewComponent
