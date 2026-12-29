package org.adkaugenblick.wetterfrosch

import android.content.Context
import android.text.SpannableString
import android.text.Spanned
import androidx.car.app.annotations.RequiresCarApi
import androidx.car.app.model.Action
import androidx.car.app.model.CarColor
import androidx.car.app.model.CarIcon
import androidx.car.app.model.ForegroundCarColorSpan
import androidx.car.app.model.GridItem
import androidx.car.app.model.GridSection
import androidx.car.app.model.Header
import androidx.car.app.model.ItemList
import androidx.car.app.model.ListTemplate
import androidx.car.app.model.MessageTemplate
import androidx.car.app.model.Row
import androidx.car.app.model.RowSection
import androidx.car.app.model.SectionedItemTemplate
import androidx.car.app.model.Template
import androidx.core.graphics.drawable.IconCompat

internal fun dashboardLayout(api:Int,gridLimit:Int,listLimit:Int):Boolean=api>=8&&gridLimit>=6&&listLimit>=1

private fun tileName(kind:WeatherTileKind)=when(kind){
    WeatherTileKind.TEMPERATURE->"Temperature"
    WeatherTileKind.WIND->"Wind"
    WeatherTileKind.GUST->"Gusts"
    WeatherTileKind.PRECIPITATION->"Precipitation · 1h"
    WeatherTileKind.FEELS_LIKE->"Feels like"
    WeatherTileKind.VISIBILITY->"Visibility"
}
private fun detail(tile:WeatherTile):String=tile.value+tile.label.substringAfter(" · ","").let{if(it.isEmpty())"" else " · $it"}

private fun iconResource(kind:WeatherTileKind)=when(kind){
    WeatherTileKind.TEMPERATURE->R.drawable.car_temp
    WeatherTileKind.WIND->R.drawable.car_wind
    WeatherTileKind.GUST->R.drawable.car_gust
    WeatherTileKind.PRECIPITATION->R.drawable.car_precip
    WeatherTileKind.FEELS_LIKE->R.drawable.car_feels
    WeatherTileKind.VISIBILITY->R.drawable.car_visibility
}

private fun icon(context:Context,id:Int)=CarIcon.Builder(IconCompat.createWithResource(context,id)).build()

internal fun alertRow(alert:AlertLine):Row{
    val color=when(alert.tone){
        AlertTone.CLEAR->CarColor.GREEN
        AlertTone.ADVISORY->CarColor.YELLOW
        AlertTone.WARNING->CarColor.RED
        AlertTone.UNKNOWN->null
    }
    val status=SpannableString(alert.text)
    if(color!=null)status.setSpan(ForegroundCarColorSpan.create(color),0,status.length,Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    return Row.Builder().setTitle("NWS weather alerts").addText(status).build()
}

@RequiresCarApi(8)
@androidx.annotation.OptIn(androidx.car.app.annotations.ExperimentalCarApi::class)
internal fun sectionedDashboard(context:Context,tiles:List<WeatherTile>,alert:AlertLine,wide:Boolean,appDrivenRefresh:Boolean=true,heading:String="Current area · Conditions unavailable"):SectionedItemTemplate {
    val grid=GridSection.Builder().setItemSize(if(wide)GridSection.ITEM_SIZE_LARGE else GridSection.ITEM_SIZE_MEDIUM)
    // Data is read-only; the host owns layout, scaling, theme and driving restrictions.
    tiles.forEach{tile->
        grid.addItem(GridItem.Builder().setImage(icon(context,iconResource(tile.kind)))
            .setTitle(if(appDrivenRefresh)tile.value else tileName(tile.kind))
            .setText(if(appDrivenRefresh)tile.label else detail(tile)).build())
    }
    val alerts=RowSection.Builder().addItem(alertRow(alert)).build()
    val summary=RowSection.Builder().addItem(Row.Builder().setTitle("Current weather").addText(heading).build()).build()
    return SectionedItemTemplate.Builder()
        .setHeader(Header.Builder().setTitle(if(appDrivenRefresh)heading else "Wetterfrosch").setStartHeaderAction(Action.APP_ICON).build())
        .setSections(if(appDrivenRefresh)listOf(grid.build(),alerts)else listOf(summary,grid.build(),alerts)).build()
}

internal fun fallbackDashboard(context:Context,tiles:List<WeatherTile>,alert:AlertLine,limit:Int,heading:String="Current area · Conditions unavailable",appDrivenRefresh:Boolean=false):ListTemplate {
    val rows=ItemList.Builder()
    val summaryRows=if(!appDrivenRefresh&&limit>=2)1 else 0
    if(summaryRows==1)rows.addItem(Row.Builder().setTitle("Current weather").addText(heading).build())
    val capacity=limit-summaryRows
    if(capacity>=7){
        tiles.forEach{t->rows.addItem(Row.Builder().setTitle(tileName(t.kind)).addText(detail(t))
            .setImage(icon(context,iconResource(t.kind)),Row.IMAGE_TYPE_SMALL).build())}
        rows.addItem(alertRow(alert))
    }else{
        // A constrained older host must not hide alerts or silently omit a measurement.
        rows.addItem(alertRow(alert))
        val available=(capacity-1).coerceAtLeast(1)
        val chunk=(tiles.size+available-1)/available
        tiles.chunked(chunk.coerceAtLeast(1)).take((capacity-1).coerceAtLeast(0)).forEach{group->
            val row=Row.Builder().setTitle(group.joinToString(" / "){tileName(it.kind)})
                .addText(group.joinToString(" / "){detail(it)})
            rows.addItem(row.build())
        }
    }
    return ListTemplate.Builder().setTitle(if(appDrivenRefresh)heading else "Wetterfrosch").setHeaderAction(Action.APP_ICON)
        .setSingleList(rows.build()).build()
}

internal fun shouldShowWelcome(hasLocation:Boolean,shownDashboard:Boolean)=!hasLocation&&!shownDashboard
internal fun weatherWelcomeTemplate():MessageTemplate=MessageTemplate.Builder("Der Froschkönig der Autobahn\nFinding your location…")
    .setTitle("Wetterfrosch").setHeaderAction(Action.APP_ICON).build()
